import { Buffer } from "node:buffer";

import {
  MAX_BODY_BYTES,
  MAX_CHAT_BYTES,
  crc32,
  receiptFor,
  timeLimit,
  toHex,
  type ChatEvent,
  type Receipt,
  type Refusal,
} from "./protocol.ts";

// The receiving side of the Web Upload Test. Reads the whole body so it crosses
// the network, works out a size and checksum, and lets the data go. Nothing
// here may log, store or forward the content.

const encoder = new TextEncoder();

export class TooLarge extends Error {}

export async function readCapped(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<Uint8Array> {
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      reader.cancel().catch(() => {});
      throw new TooLarge();
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Pull the uploaded content out of its wrapper: the `file` part of a multipart
 * body, the `message` form field, or `message` / `file.data` (base64) in JSON.
 * Anything else is the content itself. A body that no longer parses falls back
 * to the raw bytes, which won't match what was sent, so the page reports it as
 * changed on the way.
 */
export async function extractContent(raw: Uint8Array, contentType: string): Promise<Uint8Array> {
  const type = contentType.split(";")[0].trim().toLowerCase();
  try {
    if (type === "multipart/form-data" || type === "application/x-www-form-urlencoded") {
      const form = await new Response(raw as BodyInit, {
        headers: { "Content-Type": contentType },
      }).formData();
      const entry: unknown = form.get("file") ?? form.get("message");
      if (typeof entry === "string") return encoder.encode(entry);
      if (entry instanceof Blob) return new Uint8Array(await entry.arrayBuffer());
    }
    if (type === "application/json") {
      const data = JSON.parse(new TextDecoder().decode(raw)) as {
        message?: unknown;
        file?: { data?: unknown };
      } | null;
      if (typeof data?.message === "string") return encoder.encode(data.message);
      if (typeof data?.file?.data === "string") {
        return new Uint8Array(Buffer.from(data.file.data, "base64"));
      }
    }
  } catch {
    /* not the shape we expected: use the raw bytes */
  }
  return raw;
}

export function json(body: Receipt | Refusal | Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

export function refuse(status: number, error: string, message: string): Response {
  return json({ ok: false, error, message }, status);
}

export async function receiveUpload(request: Request): Promise<Response> {
  let raw: Uint8Array;
  try {
    raw = await readCapped(request.body as ReadableStream<Uint8Array> | null, MAX_BODY_BYTES);
  } catch (err) {
    if (!(err instanceof TooLarge)) throw err;
    return refuse(413, "payload_too_large", "The request is over the 15 MB limit.");
  }
  return json(receiptFor(await extractContent(raw, request.headers.get("Content-Type") ?? "")));
}

// ── AI chat ─────────────────────────────────────────────────────────────────

export const PROMPT_TOO_LONG = {
  error: "payload_too_large",
  message: "That prompt is too long. The limit is 512 KB.",
};
export const NOT_A_CHAT = {
  error: "bad_request",
  message: "What arrived wasn't JSON with a messages array.",
};

/** Read a chat request body. Returns null when it isn't one. */
export function parseChat(text: string): { prompt: string; checksum: string } | null {
  try {
    const data = JSON.parse(text) as { messages?: { content?: unknown }[]; checksum?: unknown };
    const prompt = data.messages?.at(-1)?.content;
    if (typeof prompt !== "string") return null;
    return { prompt, checksum: typeof data.checksum === "string" ? data.checksum : "" };
  } catch {
    return null;
  }
}

/** The canned reply. There is no AI: it only reports what arrived. */
export function chatReply(prompt: string, checksum: string): ChatEvent[] {
  const end = receiptFor(encoder.encode(prompt));
  const same = end.checksum === checksum;
  const count = [...prompt].length;
  const text = same
    ? `I got your prompt. All ${count.toLocaleString("en-US")} characters arrived exactly as you sent them.`
    : "Your prompt changed on the way here. This is what arrived:";
  const events: ChatEvent[] = text.split(/(?<= )/).map((delta) => ({ delta }));
  events.push(same ? { end } : { end, arrived: prompt });
  return events;
}

const WORD_DELAY_MS = 25;
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function sendSlowly(
  events: ChatEvent[],
  send: (event: ChatEvent) => void,
): Promise<void> {
  for (const event of events) {
    send(event);
    await pause(WORD_DELAY_MS);
  }
}

// ── WebSocket ───────────────────────────────────────────────────────────────

/**
 * Close a socket nobody is using, so an open tab can't hold one forever. Longer
 * than the page ever waits, or closing it would look like a DLP block.
 */
const SOCKET_LIFETIME_MS = timeLimit(MAX_BODY_BYTES) + 30_000;

export function isUpgrade(request: Request): boolean {
  return request.headers.get("Upgrade")?.toLowerCase() === "websocket";
}

/**
 * CORS doesn't cover WebSockets, so check the page that opened it. Scripts send
 * no Origin and are welcome, like curl is on the POST endpoint.
 */
export function isForeignOrigin(request: Request): boolean {
  const origin = request.headers.get("Origin");
  if (!origin) return false;
  try {
    return new URL(origin).host !== new URL(request.url).host;
  } catch {
    return true;
  }
}

async function toBytes(data: unknown): Promise<Uint8Array> {
  if (typeof data === "string") return encoder.encode(data);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (data instanceof Blob) return new Uint8Array(await data.arrayBuffer());
  return new Uint8Array();
}

export interface SocketSession {
  reply(message: unknown): void;
  close(code: number, reason: string): void;
}

/**
 * Accept a WebSocket and hand each message to `onMessage` in order. Messages
 * are queued because reading a Blob is async and could otherwise finish late.
 */
export function openSocket(
  request: Request,
  onMessage: (data: unknown, session: SocketSession) => Promise<void> | void,
): Response {
  if (isForeignOrigin(request)) {
    return refuse(403, "foreign_origin", "Open this WebSocket from dlptest.com or from a script.");
  }
  const { 0: client, 1: server } = new WebSocketPair();
  // From compatibility date 2026-04-21 binary messages arrive as Blobs unless
  // this is set before accept().
  server.binaryType = "arraybuffer";
  server.accept();

  let open = true;
  const session: SocketSession = {
    reply(message) {
      if (open) server.send(JSON.stringify(message));
    },
    close(code, reason) {
      if (!open) return;
      open = false;
      clearTimeout(timer);
      server.close(code, reason);
    },
  };
  const timer = setTimeout(() => session.close(1000, "Time limit reached"), SOCKET_LIFETIME_MS);

  let queue = Promise.resolve();
  server.addEventListener("message", (event) => {
    const data: unknown = event.data;
    queue = queue
      .then(() => (open ? onMessage(data, session) : undefined))
      .catch(() => session.close(1011, "Something went wrong"));
  });
  server.addEventListener("close", () => session.close(1000, "Bye"));
  server.addEventListener("error", () => session.close(1011, "Something went wrong"));

  return new Response(null, { status: 101, webSocket: client });
}

/** Adds up every message until SOCKET_DONE, then sends one receipt. */
export function uploadSocket(request: Request, doneMessage: string): Response {
  let bytes = 0;
  let crc = 0;
  return openSocket(request, async (data, session) => {
    if (data === doneMessage) {
      session.reply({ ok: true, bytes, checksum: toHex(crc) } satisfies Receipt);
      session.close(1000, "Done");
      return;
    }
    const chunk = await toBytes(data);
    bytes += chunk.byteLength;
    if (bytes > MAX_BODY_BYTES) {
      session.reply({
        ok: false,
        error: "payload_too_large",
        message: "The upload is over the 15 MB limit.",
      } satisfies Refusal);
      session.close(1009, "Too large");
      return;
    }
    crc = crc32(chunk, crc);
  });
}

export function chatSocket(request: Request): Response {
  return openSocket(request, async (data, session) => {
    const text = typeof data === "string" ? data : "";
    // Say so before closing. A bare close looks the same as a DLP block.
    if (encoder.encode(text).byteLength > MAX_CHAT_BYTES) {
      session.reply({ ok: false, ...PROMPT_TOO_LONG } satisfies Refusal);
      session.close(1009, "Too large");
      return;
    }
    const chat = parseChat(text);
    if (!chat) {
      session.reply({ ok: false, ...NOT_A_CHAT } satisfies Refusal);
      session.close(1007, "Not a chat request");
      return;
    }
    await sendSlowly(chatReply(chat.prompt, chat.checksum), (event) => session.reply(event));
    session.close(1000, "Done");
  });
}

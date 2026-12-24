import { MAX_FILE_BYTES, receiptFor } from "./protocol";
import { matches, readAnswer, socketMessages, split, type Attempt } from "./verdict";

// The ways the Web Upload Test sends data. Each one goes out the way real sites
// do it, so don't "simplify" them into one fetch call.

export const ENDPOINT = "/api/upload-test/";

/**
 * How long to wait for an answer. Long, because some endpoint agents hold the
 * request while they ask the user to justify it.
 */
export const TIMEOUT_MS = 60_000;

/** WebSocket frames for a big file. Small uploads go in one. */
const FRAME_BYTES = 512 * 1024;

export interface Payload {
  text: string;
  file: File;
}

/** `bytes` is what has to arrive for the upload to count as untouched. */
type Sent = { bytes: Uint8Array; attempt: Attempt };

export interface UploadMethod {
  id: string;
  name: string;
  detail: string;
  uses: "text" | "file";
  send(payload: Payload, signal: AbortSignal): Promise<Sent>;
}

const NO_ANSWER = "No answer came back.";
const TIMED_OUT = "No answer after 60 seconds.";

const utf8 = (text: string) => new TextEncoder().encode(text);
const fileBytes = async (file: Blob) => new Uint8Array(await file.arrayBuffer());

function wsUrl(path: string): string {
  const url = new URL(path, window.location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.href;
}

/**
 * `signal` plus the time limit. Done by hand because AbortSignal.any is missing
 * from older browsers, where calling it would look like a blocked upload.
 */
export function withDeadline(signal: AbortSignal) {
  const controller = new AbortController();
  let timedOut = false;
  const abort = () => controller.abort(signal.reason);
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, TIMEOUT_MS);
  signal.addEventListener("abort", abort);
  return {
    signal: controller.signal,
    whyStopped: () => (timedOut ? TIMED_OUT : NO_ANSWER),
    clear() {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    },
  };
}

async function post(init: RequestInit, signal: AbortSignal): Promise<Attempt> {
  const deadline = withDeadline(signal);
  try {
    const res = await fetch(ENDPOINT, {
      method: "POST",
      cache: "no-store",
      ...init,
      signal: deadline.signal,
    });
    return readAnswer(res.status, res.headers.get("content-type") ?? "", await res.text());
  } catch {
    signal.throwIfAborted();
    return { kind: "stopped", how: deadline.whyStopped() };
  } finally {
    deadline.clear();
  }
}

function xhr(body: FormData, signal: AbortSignal): Promise<Attempt> {
  return new Promise((resolve, reject) => {
    const req = new XMLHttpRequest();
    const abort = () => req.abort();
    req.open("POST", ENDPOINT);
    req.timeout = TIMEOUT_MS;
    req.onload = () =>
      resolve(readAnswer(req.status, req.getResponseHeader("content-type") ?? "", req.responseText));
    req.onerror = () => resolve({ kind: "stopped", how: NO_ANSWER });
    req.ontimeout = () => resolve({ kind: "stopped", how: TIMED_OUT });
    req.onabort = () => reject(signal.reason);
    req.onloadend = () => signal.removeEventListener("abort", abort);
    signal.addEventListener("abort", abort);
    req.send(body);
  });
}

/**
 * Open a WebSocket, send `messages`, and feed every reply to `onReply` until it
 * returns an attempt. Used by the uploads here and by the chat test.
 */
export function overSocket(
  path: string,
  messages: (string | Uint8Array)[],
  signal: AbortSignal,
  onReply: (data: string) => Attempt | undefined,
): Promise<Attempt> {
  return new Promise((resolve, reject) => {
    let socket: WebSocket;
    let opened = false;
    const finish = (attempt: Attempt) => {
      cleanUp();
      resolve(attempt);
    };
    const abort = () => {
      cleanUp();
      reject(signal.reason);
    };
    const timer = setTimeout(() => finish({ kind: "stopped", how: TIMED_OUT }), TIMEOUT_MS);
    const cleanUp = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      socket?.close();
    };
    try {
      socket = new WebSocket(wsUrl(path));
    } catch {
      finish({ kind: "stopped", how: "The browser wouldn't open a WebSocket." });
      return;
    }
    signal.addEventListener("abort", abort);
    socket.onopen = () => {
      opened = true;
      for (const message of messages) socket.send(message as string | Uint8Array<ArrayBuffer>);
    };
    socket.onmessage = (event) => {
      const attempt = onReply(String(event.data));
      if (attempt) finish(attempt);
    };
    // Closing after we're finished does nothing: a promise settles once.
    socket.onclose = () =>
      finish({
        kind: "stopped",
        how: opened ? "The connection was cut before an answer came back." : "The WebSocket never opened.",
      });
  });
}

function socketUpload(content: string | Uint8Array, signal: AbortSignal): Promise<Attempt> {
  return overSocket(ENDPOINT, socketMessages(content, FRAME_BYTES), signal, (data) =>
    readAnswer(200, "application/json", data),
  );
}

function fileForm(file: File): FormData {
  const form = new FormData();
  form.append("file", file, file.name);
  return form;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export const METHODS: UploadMethod[] = [
  {
    id: "form",
    name: "Form fields",
    detail: "A web form, sent as URL-encoded text",
    uses: "text",
    send: async ({ text }, signal) => ({
      bytes: utf8(text),
      attempt: await post({ body: new URLSearchParams({ message: text }) }, signal),
    }),
  },
  {
    id: "file",
    name: "File upload",
    detail: "A multipart form, how most sites take files",
    uses: "file",
    send: async ({ file }, signal) => ({
      bytes: await fileBytes(file),
      attempt: await post({ body: fileForm(file) }, signal),
    }),
  },
  {
    id: "xhr",
    name: "File upload (XHR)",
    detail: "The same upload with the older XMLHttpRequest, like jQuery uses",
    uses: "file",
    send: async ({ file }, signal) => ({
      bytes: await fileBytes(file),
      attempt: await xhr(fileForm(file), signal),
    }),
  },
  {
    id: "text",
    name: "Plain text",
    detail: "A POST with the text as the whole body",
    uses: "text",
    send: async ({ text }, signal) => ({
      bytes: utf8(text),
      attempt: await post({ body: text, headers: { "Content-Type": "text/plain" } }, signal),
    }),
  },
  {
    id: "json",
    name: "JSON",
    detail: "How web apps and APIs usually send text",
    uses: "text",
    send: async ({ text }, signal) => ({
      bytes: utf8(text),
      attempt: await post(
        { body: JSON.stringify({ message: text }), headers: { "Content-Type": "application/json" } },
        signal,
      ),
    }),
  },
  {
    id: "base64",
    name: "Base64 file in JSON",
    detail: "The file is encoded as text inside JSON, so it has to be decoded to be read",
    uses: "file",
    send: async ({ file }, signal) => {
      const bytes = await fileBytes(file);
      const body = JSON.stringify({ file: { name: file.name, data: toBase64(bytes) } });
      return {
        bytes,
        attempt: await post({ body, headers: { "Content-Type": "application/json" } }, signal),
      };
    },
  },
  {
    id: "put",
    name: "PUT",
    detail: "The raw file with no form around it, how cloud storage uploads work",
    uses: "file",
    send: async ({ file }, signal) => ({
      bytes: await fileBytes(file),
      attempt: await post({ method: "PUT", body: file }, signal),
    }),
  },
  {
    id: "split",
    name: "Split into four",
    detail: "The file is cut into four requests, like big uploads are",
    uses: "file",
    send: async ({ file }, signal) => {
      const bytes = await fileBytes(file);
      const pieces = split(bytes, 4);
      for (const [i, piece] of pieces.entries()) {
        const attempt = await post(
          {
            body: piece as Uint8Array<ArrayBuffer>,
            headers: {
              "Content-Type": "application/octet-stream",
              "X-Upload-Part": `${i + 1}/${pieces.length}`,
            },
          },
          signal,
        );
        // Stop at the first piece that didn't make it whole, like a real
        // uploader would.
        if (attempt.kind !== "arrived" || !matches(piece, attempt.receipt)) {
          return { bytes: piece, attempt };
        }
      }
      return { bytes, attempt: { kind: "arrived", receipt: receiptFor(bytes) } };
    },
  },
  {
    id: "gzip",
    name: "Gzipped file",
    detail: "The file is compressed before it's uploaded",
    uses: "file",
    send: async ({ file }, signal) => {
      if (typeof CompressionStream === "undefined") {
        return {
          bytes: new Uint8Array(),
          attempt: { kind: "unsupported", why: "This browser can't compress files." },
        };
      }
      const blob = await new Response(file.stream().pipeThrough(new CompressionStream("gzip"))).blob();
      const zipped = new File([blob], `${file.name}.gz`, { type: "application/gzip" });
      return { bytes: await fileBytes(zipped), attempt: await post({ body: fileForm(zipped) }, signal) };
    },
  },
  {
    id: "ws-text",
    name: "WebSocket text",
    detail: "One text message on an open connection, how live chat works",
    uses: "text",
    send: async ({ text }, signal) => ({
      bytes: utf8(text),
      attempt: await socketUpload(text, signal),
    }),
  },
  {
    id: "ws-file",
    name: "WebSocket file",
    detail: "The file as binary messages on an open connection",
    uses: "file",
    send: async ({ file }, signal) => {
      const bytes = await fileBytes(file);
      return { bytes, attempt: await socketUpload(bytes, signal) };
    },
  },
];

const HARMLESS = "Hello from DLP Test. There is nothing sensitive in this message.";

export function harmlessPayload(): Payload {
  return { text: HARMLESS, file: new File([HARMLESS], "hello.txt", { type: "text/plain" }) };
}

/**
 * The data for one test. The first line names the method so an incident in the
 * DLP console can be matched to it, and so a product that remembers its last
 * verdict on identical content looks again. A file the visitor picked goes out
 * untouched.
 */
export function payloadFor(method: UploadMethod, runId: string, text: string, picked: File | null): Payload {
  const tagged = `DLP Test ${runId}: ${method.name}\n${text}`;
  return {
    text: tagged,
    file: picked ?? new File([tagged], `dlptest-${runId}-${method.id}.csv`, { type: "text/csv" }),
  };
}

export function newRunId(): string {
  return Math.random().toString(36).slice(2, 6).toUpperCase().padEnd(4, "0");
}

export function fileProblem(file: File): string | null {
  if (file.size === 0) return "That file is empty.";
  if (file.size > MAX_FILE_BYTES) return "That file is over the 10 MB limit.";
  return null;
}

import {
  SOCKET_DONE,
  isReceipt,
  isRefusal,
  receiptFor,
  type Receipt,
  type Refusal,
} from "./protocol.ts";

// Decides what happened to one upload. Browser code, but free of DOM calls so
// scripts/upload-test.test.mjs can run it.

/** What came of sending something once. */
export type Attempt =
  | { kind: "arrived"; receipt: Receipt }
  /** Our own server answered and said no, so the request did get here. */
  | { kind: "refused"; refusal: Refusal }
  /**
   * It never got here, or something else answered for us. `waited` is set when
   * we gave up waiting, to how long that was in ms.
   */
  | { kind: "stopped"; how: string; waited?: number }
  | { kind: "unsupported"; why: string };

/** `bytes` is what has to arrive for the upload to count as untouched. */
export interface Sent {
  bytes: Uint8Array;
  attempt: Attempt;
  /** Names it in the result: a file name, or "text". */
  what?: string;
}

export type Outcome =
  | "through"
  | "blocked"
  | "changed"
  | "method"
  | "timeout"
  | "error"
  | "skipped";

export interface Verdict {
  outcome: Outcome;
  detail: string;
}

/**
 * Read an answer to an HTTP upload. A DLP proxy that blocks a request usually
 * answers with its own page, often with a 200, so only our exact JSON counts as
 * arrived.
 */
export function readAnswer(status: number, contentType: string, body: string): Attempt {
  if (contentType.includes("application/json")) {
    try {
      const data: unknown = JSON.parse(body);
      if (isReceipt(data)) return { kind: "arrived", receipt: data };
      if (isRefusal(data)) return { kind: "refused", refusal: data };
    } catch {
      /* not our JSON */
    }
  }
  return { kind: "stopped", how: `Something answered in our place (HTTP ${status}).` };
}

export function matches(sent: Uint8Array, receipt: Receipt): boolean {
  const expected = receiptFor(sent);
  return expected.bytes === receipt.bytes && expected.checksum === receipt.checksum;
}

export function timedOut(ms: number): Attempt {
  return { kind: "stopped", how: `No answer after ${inSeconds(ms)}.`, waited: ms };
}

function inSeconds(ms: number): string {
  const n = Math.max(1, Math.round(ms / 1000));
  return `${n} ${n === 1 ? "second" : "seconds"}`;
}

function inBytes(n: number): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? "byte" : "bytes"}`;
}

async function compressedSize(bytes: Uint8Array): Promise<number> {
  if (typeof CompressionStream === "undefined") return bytes.byteLength;
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream();
  return (await new Response(stream.pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer()).byteLength;
}

/**
 * How many times bigger `a` could be than `b` on the wire. Gzip and splitting
 * change the size outright, and browsers compress WebSocket messages without
 * telling us, which shrinks plain words far more than a zip or a photo. Taking
 * the larger ratio errs toward "can't tell" over a false "blocked".
 */
async function sizeRatio(a: Uint8Array, b: Uint8Array): Promise<number> {
  const [smallA, smallB] = await Promise.all([compressedSize(a), compressedSize(b)]);
  return Math.max(a.byteLength / Math.max(1, b.byteLength), smallA / Math.max(1, smallB));
}

/**
 * Judge an upload. When the data was stopped, `sendHarmless` sends plain text
 * of the same size the same way. If that gets through, the content is what got
 * stopped. If it doesn't, the method itself is blocked or broken here, which
 * says nothing about the DLP policy.
 *
 * A timeout needs more care, because a slow connection looks the same as a DLP
 * that swallows the request. It only counts as blocked when the harmless text
 * was fast enough that the data had plenty of time to arrive too.
 */
export async function judge(
  { bytes: sent, attempt, what }: Sent,
  sendHarmless: () => Promise<Sent>,
  now: () => number = () => performance.now(),
): Promise<Verdict> {
  if (attempt.kind === "unsupported") return { outcome: "skipped", detail: attempt.why };
  if (attempt.kind === "refused") {
    return { outcome: "error", detail: `The server said no: ${attempt.refusal.message}` };
  }
  if (attempt.kind === "arrived") {
    const data = inBytes(sent.byteLength) + (what ? ` of ${what}` : "");
    if (matches(sent, attempt.receipt)) {
      return { outcome: "through", detail: `All ${data} arrived.` };
    }
    return {
      outcome: "changed",
      detail: `Sent ${data}, and ${inBytes(attempt.receipt.bytes)} arrived with different content.`,
    };
  }
  const started = now();
  const { bytes: harmless, attempt: control } = await sendHarmless();
  const took = now() - started;
  if (control.kind === "arrived" || control.kind === "refused") {
    if (attempt.waited !== undefined && took * (await sizeRatio(sent, harmless)) > attempt.waited / 2) {
      return {
        outcome: "timeout",
        detail: `${attempt.how} Harmless text got through, but it took ${inSeconds(took)}. Your connection may be too slow to tell.`,
      };
    }
    return { outcome: "blocked", detail: `${attempt.how} Harmless text got through.` };
  }
  if (attempt.waited !== undefined && control.kind === "stopped" && control.waited !== undefined) {
    return { outcome: "timeout", detail: `${attempt.how} Harmless text timed out too.` };
  }
  return { outcome: "method", detail: `${attempt.how} Harmless text didn't get through either.` };
}

/** The upload socket's messages for some content, in order. */
export function socketMessages(content: string | Uint8Array, frameBytes: number): (string | Uint8Array)[] {
  if (typeof content === "string") return [content, SOCKET_DONE];
  const frames: (string | Uint8Array)[] = [];
  for (let i = 0; i < content.byteLength; i += frameBytes) frames.push(content.subarray(i, i + frameBytes));
  return [...frames, SOCKET_DONE];
}

/** Cut content into `count` pieces of about the same size. */
export function split(content: Uint8Array, count: number): Uint8Array[] {
  const size = Math.max(1, Math.ceil(content.byteLength / count));
  const pieces: Uint8Array[] = [];
  for (let i = 0; i < content.byteLength; i += size) pieces.push(content.subarray(i, i + size));
  return pieces;
}

const HARMLESS = "Hello from DLP Test. There is nothing sensitive in this message.";
const FILLER = "the quiet river runs past an old stone bridge where children often sit and watch small boats drift slowly toward the sea on warm summer evenings while birds sing";

/**
 * Harmless text, `size` bytes long. The words are shuffled so gzip can't squash
 * a big one down to almost nothing, which would make it a much smaller upload
 * than the data it stands in for. A shuffled block is longer than gzip looks
 * back, so repeating it is fine.
 */
export function harmlessText(size: number): string {
  const words = FILLER.split(" ");
  let block = "";
  while (block.length < Math.min(size, 128 * 1024)) {
    block += ` ${words[Math.floor(Math.random() * words.length)]}`;
  }
  const repeats = block ? Math.ceil(size / block.length) : 0;
  return (HARMLESS + block.repeat(repeats)).slice(0, size);
}

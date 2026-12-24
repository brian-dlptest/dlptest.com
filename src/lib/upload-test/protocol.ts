// Shared by the browser and the Worker for the Web Upload Test (/upload-test/).
//
// The server never sends uploaded data back. It returns a byte count and a
// checksum, and the page compares them with what it sent. Echoing the data
// would let a DLP product fire on the response, and a missed upload would look
// like a catch.

/** What the server says about data that reached it. */
export interface Receipt {
  ok: true;
  bytes: number;
  /** CRC-32 of the content, as 8 hex digits. */
  checksum: string;
}

export interface Refusal {
  ok: false;
  error: string;
  message: string;
}

/** Sent as its own WebSocket message to say the upload is finished. */
export const SOCKET_DONE = "done";

/** Largest file the page will send. */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

/** Largest request the server reads. Base64 makes a 10 MB file about 13.4 MB. */
export const MAX_BODY_BYTES = 15 * 1024 * 1024;

/** Biggest chat request, prompt and JSON wrapper together. */
export const MAX_CHAT_BYTES = 512 * 1024;

/**
 * How long the page waits for an answer, in ms. A minute, because some endpoint
 * agents hold a request while they ask the user to justify it, plus the time it
 * takes to send that many bytes at 1 Mbps.
 */
export function timeLimit(bytes: number): number {
  return 60_000 + bytes / 125;
}

const TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  TABLE[n] = c >>> 0;
}

/**
 * CRC-32 (the zip/PNG one). Pass the previous result to continue over several
 * chunks. Not SHA-256 because crypto.subtle doesn't exist on http:// pages, and
 * this page has to work in cleartext.
 */
export function crc32(bytes: Uint8Array, previous = 0): number {
  let c = ~previous >>> 0;
  for (let i = 0; i < bytes.length; i += 1) c = TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

export function toHex(crc: number): string {
  return crc.toString(16).padStart(8, "0");
}

export function receiptFor(bytes: Uint8Array): Receipt {
  return { ok: true, bytes: bytes.byteLength, checksum: toHex(crc32(bytes)) };
}

export function isReceipt(value: unknown): value is Receipt {
  const r = value as Receipt | null;
  return (
    typeof r === "object" &&
    r !== null &&
    r.ok === true &&
    typeof r.bytes === "number" &&
    typeof r.checksum === "string"
  );
}

export function isRefusal(value: unknown): value is Refusal {
  const r = value as Refusal | null;
  return typeof r === "object" && r !== null && r.ok === false && typeof r.error === "string";
}

// ── AI chat test ────────────────────────────────────────────────────────────

/** Shaped like the common chat-completions request, plus the checksum. */
export interface ChatRequest {
  model: string;
  stream: true;
  messages: { role: "user"; content: string }[];
  /** CRC-32 of the prompt as typed, so the server can tell if it changed. */
  checksum: string;
}

/**
 * One streamed piece of the reply. `end` carries the receipt. `arrived` is set
 * only when the prompt changed on the way, because then it's the redacted
 * version and the person testing needs to see it.
 */
export type ChatEvent = { delta: string } | { end: Receipt; arrived?: string };

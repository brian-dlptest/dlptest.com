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
  /** It never got here, or something else answered for us. */
  | { kind: "stopped"; how: string }
  | { kind: "unsupported"; why: string };

export type Outcome = "through" | "blocked" | "changed" | "method" | "error" | "skipped";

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

function inBytes(n: number): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? "byte" : "bytes"}`;
}

/**
 * Judge an upload. When the data was stopped, `sendHarmless` sends plain text
 * the same way. If that gets through, the content is what got stopped. If it
 * doesn't, the method itself is blocked or broken here, which says nothing
 * about the DLP policy.
 */
export async function judge(
  sent: Uint8Array,
  attempt: Attempt,
  sendHarmless: () => Promise<Attempt>,
): Promise<Verdict> {
  if (attempt.kind === "unsupported") return { outcome: "skipped", detail: attempt.why };
  if (attempt.kind === "refused") {
    return { outcome: "error", detail: `The server said no: ${attempt.refusal.message}` };
  }
  if (attempt.kind === "arrived") {
    if (matches(sent, attempt.receipt)) {
      return { outcome: "through", detail: `All ${inBytes(sent.byteLength)} arrived.` };
    }
    return {
      outcome: "changed",
      detail: `Sent ${inBytes(sent.byteLength)}, and ${inBytes(attempt.receipt.bytes)} arrived with different content.`,
    };
  }
  const control = await sendHarmless();
  if (control.kind === "arrived" || control.kind === "refused") {
    return { outcome: "blocked", detail: `${attempt.how} Harmless text got through.` };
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

import { overSocket, withDeadline } from "./methods";
import { crc32, isRefusal, toHex, type ChatEvent, type ChatRequest, type Refusal } from "./protocol";
import { readAnswer, type Attempt } from "./verdict";

// Browser side of the AI chat test.

export const CHAT_ENDPOINT = "/api/upload-test/chat/";

export type Transport = "post" | "socket";

export interface ChatHandlers {
  onDelta(text: string): void;
  /** The prompt as it arrived. Called only when it changed on the way. */
  onArrived(text: string): void;
}

function requestBody(prompt: string): string {
  const request: ChatRequest = {
    model: "dlp-test",
    stream: true,
    messages: [{ role: "user", content: prompt }],
    checksum: toHex(crc32(new TextEncoder().encode(prompt))),
  };
  return JSON.stringify(request);
}

/** Handle one event from the reply. Returns the attempt once it's complete. */
function handle(raw: string, handlers: ChatHandlers): Attempt | undefined {
  let event: ChatEvent | Refusal;
  try {
    event = JSON.parse(raw) as ChatEvent | Refusal;
  } catch {
    return undefined;
  }
  if (isRefusal(event)) return { kind: "refused", refusal: event };
  if ("delta" in event) {
    handlers.onDelta(event.delta);
    return undefined;
  }
  if (!("end" in event)) return undefined;
  if (event.arrived !== undefined) handlers.onArrived(event.arrived);
  return { kind: "arrived", receipt: event.end };
}

async function overPost(
  prompt: string,
  signal: AbortSignal,
  handlers: ChatHandlers,
): Promise<Attempt> {
  const deadline = withDeadline(signal);
  try {
    const res = await fetch(CHAT_ENDPOINT, {
      method: "POST",
      cache: "no-store",
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
      body: requestBody(prompt),
      signal: deadline.signal,
    });
    const type = res.headers.get("content-type") ?? "";
    if (!type.includes("text/event-stream") || !res.body) {
      return readAnswer(res.status, type, await res.text());
    }
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += value;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const attempt = line.startsWith("data: ") ? handle(line.slice(6), handlers) : undefined;
        if (attempt) return attempt;
      }
    }
    return { kind: "stopped", how: "The answer was cut off." };
  } catch {
    signal.throwIfAborted();
    return { kind: "stopped", how: deadline.whyStopped() };
  } finally {
    deadline.clear();
  }
}

export function sendPrompt(
  prompt: string,
  transport: Transport,
  signal: AbortSignal,
  handlers: ChatHandlers,
): Promise<Attempt> {
  return transport === "post"
    ? overPost(prompt, signal, handlers)
    : overSocket(CHAT_ENDPOINT, [requestBody(prompt)], signal, (data) => handle(data, handlers));
}

import type { APIRoute } from "astro";

import { MAX_CHAT_BYTES } from "@/lib/upload-test/protocol";
import {
  NOT_A_CHAT,
  PROMPT_TOO_LONG,
  TooLarge,
  chatReply,
  chatSocket,
  isUpgrade,
  json,
  parseChat,
  readCapped,
  refuse,
  sendSlowly,
} from "@/lib/upload-test/receive";

export const prerender = false;

// The other end of the AI chat test on /upload-test/. Takes a prompt the way
// chat tools do (a JSON POST answered with a text/event-stream, or a WebSocket)
// and streams back a canned reply about what arrived. No model is involved and
// the prompt goes nowhere else.

export const POST: APIRoute = async ({ request }) => {
  let raw: Uint8Array;
  try {
    raw = await readCapped(request.body as ReadableStream<Uint8Array> | null, MAX_CHAT_BYTES);
  } catch (err) {
    if (!(err instanceof TooLarge)) throw err;
    return refuse(413, PROMPT_TOO_LONG.error, PROMPT_TOO_LONG.message);
  }
  const chat = parseChat(new TextDecoder().decode(raw));
  if (!chat) return refuse(400, NOT_A_CHAT.error, NOT_A_CHAT.message);

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const write = (line: string) => controller.enqueue(encoder.encode(`data: ${line}\n\n`));
      try {
        await sendSlowly(chatReply(chat.prompt, chat.checksum), (e) => write(JSON.stringify(e)));
        write("[DONE]");
        controller.close();
      } catch {
        /* the browser went away */
      }
    },
  });
  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store" },
  });
};

export const GET: APIRoute = ({ request }) =>
  isUpgrade(request)
    ? chatSocket(request)
    : json({
        ok: true,
        endpoint: "/api/upload-test/chat/",
        hint: "The AI chat test on /upload-test/ posts here. There's no AI behind it.",
      });

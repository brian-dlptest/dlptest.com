import type { APIRoute } from "astro";

import { SOCKET_DONE } from "@/lib/upload-test/protocol";
import { isUpgrade, json, receiveUpload, uploadSocket } from "@/lib/upload-test/receive";

export const prerender = false;

// Receiver for the Web Upload Test page (/upload-test/). Reads the upload,
// answers with its size and CRC-32, and drops it. Unlike /api/http-post/ it
// sends no CORS headers: only our own page and scripts need to read the answer.

export const POST: APIRoute = ({ request }) => receiveUpload(request);
export const PUT: APIRoute = ({ request }) => receiveUpload(request);

export const GET: APIRoute = ({ request }) => {
  if (isUpgrade(request)) return uploadSocket(request, SOCKET_DONE);
  return json({
    ok: true,
    endpoint: "/api/upload-test/",
    hint: `POST or PUT any body, or open a WebSocket, send your data, then send "${SOCKET_DONE}" as its own message. The answer is the size and CRC-32 of what arrived. See /upload-test/ for the browser page.`,
  });
};

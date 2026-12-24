/**
 * Tests for the Web Upload Test's verdicts (src/lib/upload-test/).
 *
 * The page's whole job is telling "blocked" from "got through", so the ways it
 * could get that wrong are what's checked: a proxy block page that answers 200,
 * a method that's broken for everything, and data that was altered on the way.
 *
 * Loads the real modules through Node's type stripping, like
 * scripts/generator.test.mjs. The WebSocket and fetch code needs a browser and
 * a Worker, so it isn't covered here.
 */
import { crc32 as nodeCrc32 } from "node:zlib";

import { crc32, receiptFor, toHex } from "../src/lib/upload-test/protocol.ts";
import { chatReply, extractContent, isForeignOrigin, parseChat } from "../src/lib/upload-test/receive.ts";
import { judge, readAnswer, socketMessages, split } from "../src/lib/upload-test/verdict.ts";

let fail = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "ok  " : "FAIL"}  ${name}`);
  if (!ok) {
    if (detail) console.log(`      ${detail}`);
    fail += 1;
  }
}

const utf8 = (s) => new TextEncoder().encode(s);
const text = (b) => new TextDecoder().decode(b);
const JSON_TYPE = "application/json";

// ─── Checksum ────────────────────────────────────────────────────────────────

const binary = Uint8Array.from({ length: 5000 }, (_, i) => (i * 31) & 0xff);
check("crc32 matches zlib", crc32(binary) === nodeCrc32(binary));
check("crc32 of nothing is 0", toHex(crc32(new Uint8Array())) === "00000000");
check(
  "crc32 continues across chunks",
  crc32(binary.subarray(1234), crc32(binary.subarray(0, 1234))) === crc32(binary),
);

// ─── Reading the upload out of its wrapper ───────────────────────────────────

const content = "Robert Aragon,489-36-8350\nZoë & Co = 100%+";
async function unwrapped(body, type) {
  const res = new Response(body, type ? { headers: { "Content-Type": type } } : {});
  return extractContent(new Uint8Array(await res.arrayBuffer()), res.headers.get("Content-Type") ?? "");
}
const form = new FormData();
form.append("file", new File([binary], "a.bin"));
check("multipart file", Buffer.compare(await unwrapped(form), binary) === 0);
check("form field", text(await unwrapped(new URLSearchParams({ message: content }))) === content);
check("JSON message", text(await unwrapped(JSON.stringify({ message: content }), JSON_TYPE)) === content);
const encoded = JSON.stringify({ file: { name: "a", data: Buffer.from(binary).toString("base64") } });
check("base64 file in JSON", Buffer.compare(await unwrapped(encoded, JSON_TYPE), binary) === 0);
check("raw body", text(await unwrapped(content, "text/csv")) === content);
check("broken JSON falls back to the raw bytes", text(await unwrapped("{oops", JSON_TYPE)) === "{oops");
check("JSON null falls back to the raw bytes", text(await unwrapped("null", JSON_TYPE)) === "null");

// ─── Reading an answer ───────────────────────────────────────────────────────

const sent = utf8(content);
const good = JSON.stringify(receiptFor(sent));
check("our receipt counts as arrived", readAnswer(200, JSON_TYPE, good).kind === "arrived");
check("a block page with a 200 doesn't", readAnswer(200, "text/html", "<h1>Blocked</h1>").kind === "stopped");
check("someone else's JSON doesn't", readAnswer(200, JSON_TYPE, '{"ok":true}').kind === "stopped");
check("our own error is told apart", readAnswer(413, JSON_TYPE, '{"ok":false,"error":"x","message":"y"}').kind === "refused");

// ─── Verdicts ────────────────────────────────────────────────────────────────

const arrived = { kind: "arrived", receipt: receiptFor(sent) };
const stopped = { kind: "stopped", how: "No answer came back." };
let harmlessSends = 0;
const harmless = (attempt) => async () => {
  harmlessSends += 1;
  return attempt;
};
async function verdict(attempt, control) {
  return (await judge(sent, attempt, harmless(control))).outcome;
}
check("identical data got through", (await verdict(arrived, stopped)) === "through");
const redacted = { kind: "arrived", receipt: receiptFor(utf8(content.replace("489-36-8350", "XXX-XX-XXXX"))) };
check("same length, different content is changed", (await verdict(redacted, stopped)) === "changed");
check("an error from our server isn't a block", (await verdict({ kind: "refused", refusal: { message: "" } }, stopped)) === "error");
check("harmless text isn't sent unless the data was stopped", harmlessSends === 0);
check("stopped, harmless text arrives: blocked", (await verdict(stopped, arrived)) === "blocked");
check("stopped, harmless text stopped too: method blocked", (await verdict(stopped, stopped)) === "method");
check("the browser can't do it: not tested", (await verdict({ kind: "unsupported", why: "" }, arrived)) === "skipped");

// ─── Splitting ───────────────────────────────────────────────────────────────

for (const size of [1, 3, 4, 5, 5000]) {
  const pieces = split(binary.subarray(0, size), 4);
  const whole = Buffer.concat(pieces);
  check(`split ${size} bytes`, pieces.length <= 4 && whole.equals(Buffer.from(binary.subarray(0, size))));
}
check("a big file goes out in several frames, then done", socketMessages(binary, 2000).length === 4 && socketMessages(binary, 2000).at(-1) === "done");

// ─── Chat ────────────────────────────────────────────────────────────────────

const prompt = "My SSN is 489-36-8350";
const sum = toHex(crc32(utf8(prompt)));
check("a prompt that arrived whole isn't sent back", !JSON.stringify(chatReply(prompt, sum)).includes("489-36"));
check("a changed prompt is shown as it arrived", chatReply("My SSN is [removed]", sum).at(-1).arrived === "My SSN is [removed]");
check("chat request parses", parseChat(JSON.stringify({ messages: [{ content: prompt }], checksum: sum }))?.prompt === prompt);
check("junk isn't a chat request", parseChat("nope") === null && parseChat("null") === null && parseChat('{"messages":[]}') === null);

// ─── Who may open the WebSocket ──────────────────────────────────────────────

const from = (origin) => isForeignOrigin(new Request("https://dlptest.com/api/upload-test/", { headers: origin ? { Origin: origin } : {} }));
check("our page may", !from("https://dlptest.com"));
check("a script with no Origin may", !from(""));
check("another site may not", from("https://dlptest.com.evil.example") && from("null"));

if (fail) {
  console.error(`\n${fail} failed`);
  process.exit(1);
}
console.log("\nAll passed");

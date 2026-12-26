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
import { crc32 as nodeCrc32, gzipSync } from "node:zlib";

import { MAX_BODY_BYTES, crc32, receiptFor, timeLimit, toHex } from "../src/lib/upload-test/protocol.ts";
import { chatReply, extractContent, isForeignOrigin, parseChat } from "../src/lib/upload-test/receive.ts";
import { harmlessText, judge, readAnswer, socketMessages, split, timedOut } from "../src/lib/upload-test/verdict.ts";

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
/** `took` is how long the harmless text takes, in ms. `size` is how much of it was sent. */
async function verdict(attempt, control, took = 200, size = sent.byteLength) {
  let clock = 0;
  const sendHarmless = async () => {
    harmlessSends += 1;
    clock += took;
    return { bytes: new Uint8Array(size), attempt: control };
  };
  return (await judge({ bytes: sent, attempt }, sendHarmless, () => clock)).outcome;
}
check("identical data got through", (await verdict(arrived, stopped)) === "through");
const detailFor = async (attempt, what) => (await judge({ bytes: sent, attempt, what }, () => {})).detail;
const other = { kind: "arrived", receipt: receiptFor(utf8("something else")) };
check(
  "the result names what was sent",
  (await detailFor(arrived, "customers.csv")) === `All ${sent.byteLength} bytes of customers.csv arrived.` &&
    (await detailFor(other, "text")).startsWith(`Sent ${sent.byteLength} bytes of text, and 14 bytes arrived`),
);
check("the chat test has nothing to name", (await detailFor(arrived)) === `All ${sent.byteLength} bytes arrived.`);
const redacted = { kind: "arrived", receipt: receiptFor(utf8(content.replace("489-36-8350", "XXX-XX-XXXX"))) };
check("same length, different content is changed", (await verdict(redacted, stopped)) === "changed");
check("an error from our server isn't a block", (await verdict({ kind: "refused", refusal: { message: "" } }, stopped)) === "error");
check("harmless text isn't sent unless the data was stopped", harmlessSends === 0);
check("stopped, harmless text arrives: blocked", (await verdict(stopped, arrived)) === "blocked");
check("stopped, harmless text stopped too: method blocked", (await verdict(stopped, stopped)) === "method");
check("the browser can't do it: not tested", (await verdict({ kind: "unsupported", why: "" }, arrived)) === "skipped");

// ─── Slow connections ────────────────────────────────────────────────────────
// A slow upload and a DLP that swallows the request both end in a timeout.

const gaveUp = timedOut(60_000);
check("timed out, harmless text is quick: blocked", (await verdict(gaveUp, arrived)) === "blocked");
check("timed out, harmless text times out too: can't tell", (await verdict(gaveUp, gaveUp)) === "timeout");
check("timed out, harmless text only just makes it: can't tell", (await verdict(gaveUp, arrived, 55_000)) === "timeout");
check(
  "timed out, harmless text was smaller and slow for its size: can't tell",
  (await verdict(gaveUp, arrived, 20_000, sent.byteLength / 4)) === "timeout",
);
// The WebSocket case: 3 MB that won't compress, next to 3 MB of words that will.
const zipLike = crypto.getRandomValues(new Uint8Array(65_536));
const bigFile = Buffer.concat(Array.from({ length: 48 }, () => zipLike));
async function bigVerdict(took) {
  let clock = 0;
  const sendHarmless = async () => {
    clock += took;
    return { bytes: utf8(harmlessText(bigFile.byteLength)), attempt: arrived };
  };
  return (await judge({ bytes: bigFile, attempt: gaveUp }, sendHarmless, () => clock)).outcome;
}
check("timed out, harmless text was quicker only because it compresses: can't tell", (await bigVerdict(15_000)) === "timeout");
check("timed out, harmless text was quick even allowing for that: blocked", (await bigVerdict(2_000)) === "blocked");
check("timed out, harmless text gets a block page: method blocked", (await verdict(gaveUp, stopped)) === "method");
check("cut off right away, slow harmless text: still blocked", (await verdict(stopped, arrived, 55_000)) === "blocked");
check("a small upload gets a minute", Math.round(timeLimit(500) / 1000) === 60);
// 10 MB takes about 84 seconds to send at 1 Mbps.
check("a 10 MB upload at 1 Mbps still leaves most of a minute to answer", timeLimit(10 * 1024 * 1024) > 84_000 + 50_000);
check("the biggest upload still ends", timeLimit(MAX_BODY_BYTES) < 5 * 60_000);

for (const size of [1, 64, 65, 500, 3_000_000]) {
  check(`harmless text is ${size} bytes`, utf8(harmlessText(size)).byteLength === size);
}
check("harmless text has no digits in it", !/\d/.test(harmlessText(200_000)));
const squashed = gzipSync(harmlessText(3_000_000)).byteLength;
check("a big harmless file stays big when gzipped", squashed > 300_000, `${squashed} bytes`);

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

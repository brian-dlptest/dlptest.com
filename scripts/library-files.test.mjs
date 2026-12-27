/**
 * Checks that the Sample Data page's file lists match what is in public/library/:
 * no dead download links, and no test file that the page forgot.
 * What's inside each file is checked by scripts/sample-files/verify.py.
 */
import { existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { libraryCategories, testFileCategories } from "../src/data/library-files.ts";

const inPublic = (path) => fileURLToPath(new URL(`../public${path}`, import.meta.url));
let fail = 0;
function check(label, problems) {
  console.log(`${problems.length ? "FAIL" : "ok  "} ${label}${problems.length ? `: ${problems.join(", ")}` : ""}`);
  if (problems.length) fail++;
}

const all = [...testFileCategories, ...libraryCategories];
const ids = all.map((c) => c.id);
check("category ids are unique", ids.filter((id, i) => ids.indexOf(id) !== i));
const local = all.flatMap((c) => c.files).filter((f) => f.url.startsWith("/library/"));
check(`all ${local.length} files on the page exist`, local.map((f) => f.url).filter((url) => !existsSync(inPublic(url))));
for (const { basePath, files } of testFileCategories) {
  const listed = new Set(files.map((f) => f.filename));
  check(`every file in ${basePath} is on the page`, readdirSync(inPublic(basePath)).filter((f) => !f.startsWith(".") && !listed.has(f)));
}

if (fail) {
  console.error(`\n${fail} check(s) failed`);
  process.exit(1);
}
console.log("\nAll library file checks passed.");

# dlptest.com — Development Notes

## Workflow

This repo has more than one contributor — **do not push directly to `staging` or `main`**. All work goes through pull requests.

**Branch layout:**
- `main` — production. Deploys to dlptest.com.
- `staging` — integration. Deploys to staging.dlptest.com.
- `feature/<short-name>` — day-to-day work. Branch off `staging`.

**For every change Claude makes:**
1. Start from latest `staging`: `git checkout staging && git pull`.
2. Create a feature branch: `git checkout -b feature/<short-name>` (kebab-case, describes the change).
3. Commit on the feature branch.
4. Open a PR into `staging` with `gh pr create --base staging --fill` (gh is authenticated as `brian-dlptest`).
5. Do **not** merge the PR — leave it for human review.

**Releases (`staging` → `main`)** are opened by a human, not by Claude, unless explicitly asked.

**Narrow exceptions where direct push to `staging` is acceptable** (still ask first if unsure):
- Trivial copy/typo fixes the user explicitly says to push directly.
- A branch the user explicitly names as theirs (e.g., `brian/experiments`).

When the user says "commit and push" without specifying a branch, assume the feature-branch workflow above — don't push to `staging` directly.

> The same workflow lives in `.cursor/rules/workflow.mdc` so Cursor follows it too. If you change one, change the other.

---

## Writing style

The site should sound like Brian wrote it. Read [`VOICE.md`](VOICE.md) before writing or editing any copy.

Don't invent his opinions or experience. If a page needs his take, ask him. He'd rather talk it through than type it, so write from what he says.

---

## Endpoint DLP Test Plan — test data review is part of every change

The workbook at `/endpoint-dlp-test-plan/` is generated from `scripts/dlp-test-plan/`. **Never hand-edit the .xlsx.**

The files the plan asks testers to use live in `scripts/dlp-test-plan/test-data/`. `test-data/cases.json` maps every workbook row to them, by row ID **and** row name.

Row IDs are reassigned on every build (`renumber.py` numbers rows by sheet position), so inserting or removing one row shifts every ID below it. In v6 → v7, 14 IDs moved, and five v6 Usability IDs now name tests that did not exist in v6. A check on the set of IDs would pass all of that, which is why `cases.json` stores names too.

`renumber.py` rewrites the IDs in `cases.json` along with the content modules, so each case follows its row.

**If a change adds, removes, merges or rewords a row, review the test data against it before shipping the version.** The procedure and its decision rules are in [`scripts/dlp-test-plan/TEST-DATA-REVIEW.md`](scripts/dlp-test-plan/TEST-DATA-REVIEW.md); it is step 4 of the build workflow. `verify.py` enforces the mechanical part. It fails when:
- a row is missing from `cases.json`, its name there differs from the workbook, or its steps no longer match the case's `steps_sha`;
- `reviewed_for_version` differs from `VERSION`;
- two cases share an ID;
- a committed file is used by no case (an orphan), or a case names a file that does not exist;
- a README under `test-data/`, or a file or folder name, mentions a row ID. Folders are named by content and IDs live only in `cases.json`, so nothing else drifts on a renumber.

After the review, `verify.py --stamp` records each row's steps hash and sets `reviewed_for_version`.

Credential-shaped files and nested git repositories are **not** committed, because GitHub push protection rejects fake key-shaped strings. `test-data/tools/build.py local` builds them into the gitignored `test-data/generated/` and touches no tracked file. `build.py refresh <stage>` is the only command that rewrites committed payloads. Write any credential-shaped literal in generator source with `syn()` fragments.

The R2 object at the download URL is overwritten on every publish, and the `v=` parameter is a cache-buster the downloads route never reads. Earlier workbooks still rebuild from git (`git worktree add /tmp/plan-v6 22e0667`, then run that tree's `build.py`). The Change Log's ID map is the quick way to see what moved; git is the fallback.

---

## Completed

### Copy-to-clipboard buttons on sample data tables (PR #14)
Added per-row **Copy** buttons and a **Copy all** button (top-right header cell) to all four sample-data tables. Implemented via `src/components/CopyRowScript.astro` — a shared component that injects JS via event delegation on any `<div data-copy-table>` wrapper. Copies tab-separated values; degrades gracefully without JS. Applied to:
- `src/pages/sample-data/index.astro`
- `src/pages/sample-data/namessndob.astro`
- `src/pages/sample-data/nameccnzip.astro`
- `src/pages/sample-data/namedobemail.astro`

---

### Dataset expansion (PR #15)
Added 6 new dataset types to the `/generate/` page (`src/lib/data-generator.ts`):
- UK National Insurance numbers (`AB 12 34 56 C`) + NHS Number — `uk-identity`
- Canadian Social Insurance Numbers (Luhn, `XXX-XXX-XXX`) + Province — `canada-sin`
- Passport numbers (letter + 8 digits) + Country — `passport`
- EU VAT numbers + IBAN + Country — `eu-vat`
- NPI (10-digit Luhn) + DEA Number + Specialty — `npi-provider`
- Driver's license numbers (state-formatted) + State — `driver-license`

Options in `<select>` are grouped into optgroups: US PII/PCI, US Specialized, International.

---

### Fix CCN Luhn check digit (PR #18)
The `luhnCheckDigit` function in `src/lib/data-generator.ts` used a left-to-right parity loop that doubled the wrong digit positions, causing every generated credit card number to fail Luhn validation. Replaced with a right-to-left iteration (`doubleNext = true` starting from the rightmost partial digit), matching the canonical Luhn spec and the fix shipped in robserver v2.7.7. Applies correctly to both 16-digit cards (Visa, Mastercard, Discover) and 15-digit AMEX.

---

### Regex Test page + MCP regex tools (PRs #154–#158)
A `/regex/` regex workbench for DLP rule authoring, plus three MCP tools. Delivered as a stack of 5 PRs into `staging` (merge in order #154 → #158). All regex code lives in `src/lib/regex/`.

- **`src/lib/regex/dlp-patterns.ts`** — single source of truth: a curated library of 103 DLP-relevant regexes across 7 categories (Personal Identity, Financial/PCI, Healthcare/PHI, Network/Tech, Credentials/Secrets, Government/Tax, International). ECMAScript syntax; each entry has a sample `example`. Validated by `npm run regex:validate` (compiles every pattern, asserts examples match, checks unique ids). Backs both the page's library tab and the MCP `list_dlp_patterns` tool. Fake credential-shaped examples are assembled via a `syn()` helper so GitHub secret scanning doesn't false-positive (PR #154).
- **`src/lib/regex/engines.ts`** — `runMatch()` / `runReplace()` over two WASM-free engines: native ECMAScript `RegExp` and `re2js` (pure-JS RE2/Go, linear-time/ReDoS-safe). Pure, synchronous, with input/pattern/match caps so it's safe server-side (PR #155).
- **`src/lib/regex/pcre.ts`** — browser-only PCRE engine (`pcre2-wasm`, base64-inlined). Lazy-loaded via dynamic `import()` only when the PCRE flavor is selected; never in the Worker. Needs `'wasm-unsafe-eval'` in the CSP (`src/middleware.ts` + `public/_headers`, kept in sync) (PR #156).
- **`src/lib/regex/explain.ts`** — pattern → plain-English token breakdown. **`share.ts`** — workbench state ↔ URL hash (PRs #155, #157).
- **`src/lib/regex/generate-match.ts`** — bounded, self-verifying generator that synthesizes strings matching a pattern (rejects backreferences/look-around; verifies output before returning) (PR #158).
- **`src/pages/regex/index.astro`** — the workbench: pattern + flag toggles, live match highlighting, capture-group panel, three-engine selector, Match/Substitution tabs, live Explanation, a searchable/paginated DLP pattern library, and Copy-link sharing. Fully client-side. **Note:** JS-created elements (match cards, library cards, explanation rows) need `:global()` selectors in the scoped `<style>` — same pattern as the data generator's copy buttons.
- **MCP tools** added to `src/lib/mcp/tools.ts`: `regex_test` (match, RE2 default, ReDoS caps), `list_dlp_patterns` (the library), `regex_generate_matches` (reverse: pattern → verified samples). Documented on `/mcp/` and in `public/mcp-setup-readme.md`.

Engine choice rationale: only PCRE needs WASM (browser-only, lazy); ECMAScript and RE2 are free. `.NET` and Python `re` have no lightweight WASM build, so they're documented on the page as "closest match = PCRE" rather than shipped as engines.

> Requires Node ≥22.12 (Astro 6). The default `node` may be older — see the `dlptest-dev` config in `.claude/launch.json`.

---

### Web Upload Test and AI Chat Test pages
`/upload-test/` sends the same fake data 11 ways (form, multipart, XHR, plain text, JSON, base64, PUT, split, gzip, WebSocket text and binary) and shows which got through. `/ai-chat-test/` sends a prompt the way AI tools do, with no AI behind it. They share the code in `src/lib/upload-test/`; endpoints are `/api/upload-test/` and `/api/upload-test/chat/`.

- **A run sends the text or the file, never both.** The page used to send a picked file in 7 tests and the text box in the other 4, and nobody could tell which result was which. Text runs all 11 (the file tests send it as a .csv file). A file runs only the 7 file tests.
- **The server answers with size and CRC-32 only, never the content.** Otherwise a DLP that reads responses could fire on the answer and make an upload that got through look blocked. The one exception: the chat sends a prompt back when its checksum shows it changed, so people can see what was redacted. CRC-32 because `crypto.subtle` doesn't exist over `http://`.
- **"Blocked" needs a control.** When an upload doesn't arrive, the page sends harmless text of the same size the same way. If that arrives, it's "Blocked". If it doesn't, it's "Method blocked". The logic is `judge()` in `verdict.ts`.
- **The control has to be the same size.** A tiny one gets through a slow connection that a 10 MB file can't, which used to show as "Blocked". The time limit grows with the upload (`timeLimit()`), and a timeout only counts as blocked when the harmless text was quick. Otherwise it's "Timed out". The server's socket lifetime has to stay longer than the longest `timeLimit()`.
- **Our own errors must reach the page as a `Refusal`,** on the WebSocket too. A bare close or a cut connection reads as a DLP block.
- Nothing is logged, stored, or forwarded. The page says so, so keep it true.
- `npm run upload:test` (part of `npm run check`) covers the verdicts. `verdict.ts`, `receive.ts`, and `protocol.ts` have to stay strip-safe for it.
- The rate limit is in `infra/cloudflare-rate-limits.tf`, sharing the `/api/http-post` rule because the plan caps us at two.

---

### Ready-made test files on Sample Data
Six cards on `/sample-data/` with 34 downloads: everyday files, text in images, archives, password-protected, hidden inside documents, and disguised. They're committed in `public/library/` and listed in `testFileCategories` (`src/data/library-files.ts`).

- **Every file holds the same 10 people,** the first 10 rows of `sampleData`, so the right answer is always 10 SSNs and 10 cards. If those rows change, rebuild the files.
- `scripts/sample-files/build.py` makes them and `verify.py` opens each one to check the data is where the page says and nowhere easier. Run both after any change; setup is in `build.py`'s docstring. Python isn't in CI, so `npm run library:test` (part of `npm run check`) only checks that the page and the folder match.
- **Write Excel files with XlsxWriter.** openpyxl puts text inside each cell, where Excel uses `xl/sharedStrings.xml`, so a scanner could miss the file for the wrong reason.
- The Endpoint DLP Test Plan has its own files in `scripts/dlp-test-plan/test-data/`. The two sets are separate.

---

## Backlog

Brian asked to hold these until he brings them up:
- A test for sending data by email.
- Setup guides for each DLP vendor.

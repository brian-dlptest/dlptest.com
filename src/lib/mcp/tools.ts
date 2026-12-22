// MCP tool registry. Each tool is a thin wrapper around the existing
// data-generator: generateDataset() for the preset pages, generateCustom()
// for the /generate/ page. Tool names deliberately spell out the data type
// (generate_ssn, generate_credit_card, …) because tool names and
// descriptions are serialized into the `tools/list` response — that's the
// payload a DLP product sees when inspecting MCP traffic, and the keywords
// here are what most pattern-based scanners will match on.

import {
  FIELD_TYPE_DEFS,
  NEAR_MISS_TYPES,
  generateCustom,
  generateDataset,
  rowsToCsv,
  type BankingRow,
  type CardTypeName,
  type CustomField,
  type FieldTypeKey,
  type GenerateResult,
  type HipaaRow,
  type PiiDobEmailRow,
  type PiiSsnCcnRow,
  type PresetDatasetType,
} from "@/lib/data-generator";
import {
  DLP_CATEGORIES,
  DLP_PATTERNS,
  type DlpCategory,
  type DlpPattern,
} from "@/lib/regex/dlp-patterns";
import { runMatch } from "@/lib/regex/engines";
import {
  MAX_CUSTOM_PATTERN_LENGTH,
  generateMatchingStrings,
  matchGeneratorFactory,
} from "@/lib/regex/generate-match";

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (args: Record<string, unknown>, request?: Request) => string;
}

export const MAX_COUNT = 500;
export const DEFAULT_COUNT = 50;
export const MAX_FIELDS = 20;

const VALID_FIELD_TYPES = new Set<FieldTypeKey>(
  Object.keys(FIELD_TYPE_DEFS) as FieldTypeKey[],
);
const VALID_CARD_BRANDS = new Set<CardTypeName>([
  "Visa",
  "Mastercard",
  "American Express",
  "Discover",
]);

function clampCount(raw: unknown): number {
  const n = typeof raw === "number" && Number.isFinite(raw) ? raw : DEFAULT_COUNT;
  return Math.max(1, Math.min(MAX_COUNT, Math.floor(n)));
}

function pickFormat(raw: unknown): "json" | "csv" {
  return raw === "csv" ? "csv" : "json";
}

function randomSeed(): number {
  return Math.floor(Math.random() * 0xffffffff);
}

function formatResult(result: GenerateResult, format: "json" | "csv"): string {
  if (format === "csv") return rowsToCsv(result);
  return JSON.stringify(
    {
      dataset: result.dataset,
      columns: result.columns,
      rows: result.rows,
      ...(result.nearMisses && { nearMisses: result.nearMisses }),
    },
    null,
    2,
  );
}

const COUNT_AND_FORMAT_SCHEMA = {
  count: {
    type: "integer",
    minimum: 1,
    maximum: MAX_COUNT,
    default: DEFAULT_COUNT,
    description: `Number of rows to return (1–${MAX_COUNT}). Default ${DEFAULT_COUNT}.`,
  },
  format: {
    type: "string",
    enum: ["json", "csv"],
    default: "json",
    description: "Output format. 'json' returns a structured object; 'csv' returns a CSV string.",
  },
} as const;

function makePresetTool(
  name: string,
  description: string,
  dataset: PresetDatasetType,
): ToolDefinition {
  return {
    name,
    description,
    inputSchema: {
      type: "object",
      properties: COUNT_AND_FORMAT_SCHEMA,
      additionalProperties: false,
    },
    handler: (args) => {
      const count = clampCount(args["count"]);
      const format = pickFormat(args["format"]);
      const result = generateDataset({ dataset, count, seed: randomSeed() });
      return formatResult(result, format);
    },
  };
}

// ─── Preset tools (mirror the /sample-data/ pages and /generate/ presets) ───

const presetTools: ToolDefinition[] = [
  makePresetTool(
    "generate_pii_ssn_ccn",
    "Generate synthetic US PII rows containing full name, Social Security Number (SSN), and credit card number (Luhn-valid). Returns 1–500 rows of fake data — never real PII. Useful as a DLP test target for rules that match on SSN + CCN co-occurrence.",
    "pii-ssn-ccn",
  ),
  makePresetTool(
    "generate_pii_ssn_dob",
    "Generate synthetic US PII rows containing full name, Social Security Number (SSN), and date of birth (DOB). Synthetic only — never real identities.",
    "pii-ssn-dob",
  ),
  makePresetTool(
    "generate_pci_credit_card",
    "Generate synthetic PCI/CCN rows containing first name, last name, ZIP code, credit card number (Luhn-valid, Visa/Mastercard/Amex/Discover), and expiration date. Fake test data only.",
    "pci-ccn-zip",
  ),
  makePresetTool(
    "generate_pii_email",
    "Generate synthetic PII rows containing first name, last name, date of birth (DOB), and email address. Synthetic data only.",
    "pii-dob-email",
  ),
  makePresetTool(
    "generate_hipaa_phi",
    "Generate synthetic HIPAA / PHI rows containing first name, last name, DOB, MRN (medical record number), ICD-10 diagnosis code, CPT procedure code, and phone number. Fake data only.",
    "hipaa",
  ),
  makePresetTool(
    "generate_banking",
    "Generate synthetic US banking rows containing name, ABA routing number (check-digit valid), bank account number, and phone. Fake data only.",
    "banking",
  ),
  makePresetTool(
    "generate_uk_identity",
    "Generate synthetic UK identity rows containing first name, last name, UK National Insurance number (NI / NINO), NHS Number (mod-11 valid), and DOB. Fake data only.",
    "uk-identity",
  ),
  makePresetTool(
    "generate_canada_sin",
    "Generate synthetic Canadian SIN rows containing first name, last name, Social Insurance Number (Luhn-valid), province, and DOB. Fake data only.",
    "canada-sin",
  ),
  makePresetTool(
    "generate_passport",
    "Generate synthetic passport rows containing first name, last name, passport number (letter + 8 digits), country, DOB, and expiry. Fake data only.",
    "passport",
  ),
  makePresetTool(
    "generate_eu_vat",
    "Generate synthetic EU VAT rows containing name, EU VAT number (country-formatted), IBAN, and country. Fake data only.",
    "eu-vat",
  ),
  makePresetTool(
    "generate_npi_provider",
    "Generate synthetic healthcare provider rows containing first name, last name, NPI (10-digit Luhn-valid), DEA number (check-digit valid), and medical specialty. Fake data only.",
    "npi-provider",
  ),
  makePresetTool(
    "generate_driver_license",
    "Generate synthetic driver's license rows containing first name, last name, state-formatted DL number, US state, and DOB. Fake data only.",
    "driver-license",
  ),
];

// ─── Custom tool ────────────────────────────────────────────────────────────

const customTool: ToolDefinition = {
  name: "generate_custom",
  description:
    "Build a custom synthetic dataset from an arbitrary list of fields. Each field has a `name` (column header) and a `type` drawn from the full library used by the /generate/ page (SSN, credit-card, DOB, email, phone, MRN, NPI, DEA, IBAN, UK NI, NHS, Canadian SIN, EU VAT, passport, driver's license, IPv4, etc.). Supports optional per-field `blankPct` (0–100), `nearMissPct` (0–100: values that keep the format but fail a validation rule DLP engines check, such as an SSN with group 00 or a card number that fails Luhn; JSON output then includes a `nearMisses` answer key), `delimiter`, and `cardBrands` filter. Type `custom-regex` takes a `pattern` and generates values that fully match it. Returns 1–500 rows of synthetic test data — never real PII.",
  inputSchema: {
    type: "object",
    required: ["fields"],
    properties: {
      fields: {
        type: "array",
        minItems: 1,
        maxItems: MAX_FIELDS,
        description: `Up to ${MAX_FIELDS} field definitions.`,
        items: {
          type: "object",
          required: ["name", "type"],
          properties: {
            name: {
              type: "string",
              maxLength: 50,
              description: "Column header for this field.",
            },
            type: {
              type: "string",
              enum: Object.keys(FIELD_TYPE_DEFS),
              description: "Field generator type. See FIELD_TYPE_DEFS for the full list.",
            },
            blankPct: {
              type: "number",
              minimum: 0,
              maximum: 100,
              default: 0,
              description: "Probability (0–100) that this field is blank in any given row.",
            },
            nearMissPct: {
              type: "number",
              minimum: 0,
              maximum: 100,
              default: 0,
              description: `Probability (0–100) that a non-blank value is a near miss: right format, but fails a validation rule, so a well-tuned DLP policy should not flag it. Supported types: ${NEAR_MISS_TYPES.join(", ")}.`,
            },
            pattern: {
              type: "string",
              maxLength: MAX_CUSTOM_PATTERN_LENGTH,
              description: "Required for type `custom-regex`: the regex every generated value must fully match (literals, classes, groups, alternation, bounded quantifiers; no look-around or backreferences).",
            },
            delimiter: {
              type: "string",
              maxLength: 5,
              description:
                "Override delimiter for types that support it (ssn, credit-card, dob, phone, card-expiry, mrn, uk-nin, nhs-number, canada-sin).",
            },
            cardBrands: {
              type: "array",
              items: {
                type: "string",
                enum: ["Visa", "Mastercard", "American Express", "Discover"],
              },
              description: "Restrict credit-card / credit-card-type fields to these brands.",
            },
          },
          additionalProperties: false,
        },
      },
      count: COUNT_AND_FORMAT_SCHEMA.count,
      format: COUNT_AND_FORMAT_SCHEMA.format,
    },
    additionalProperties: false,
  },
  handler: (args) => {
    const rawFields = args["fields"];
    if (!Array.isArray(rawFields) || rawFields.length === 0) {
      throw new Error("`fields` is required and must be a non-empty array");
    }
    if (rawFields.length > MAX_FIELDS) {
      throw new Error(`too many fields (max ${MAX_FIELDS})`);
    }

    const fields: CustomField[] = [];
    for (const f of rawFields) {
      if (typeof f !== "object" || f === null) {
        throw new Error("each field must be an object");
      }
      const field = f as Record<string, unknown>;
      const name = typeof field["name"] === "string" ? field["name"].trim() : "";
      if (!name || name.length > 50) {
        throw new Error("each field must have a non-empty `name` (max 50 chars)");
      }
      const type = field["type"];
      if (typeof type !== "string" || !VALID_FIELD_TYPES.has(type as FieldTypeKey)) {
        throw new Error(
          `invalid field type: ${String(type)}. Valid types: ${Object.keys(FIELD_TYPE_DEFS).join(", ")}`,
        );
      }
      const percent = (raw: unknown) =>
        typeof raw === "number" && Number.isFinite(raw) ? Math.max(0, Math.min(100, raw)) : 0;
      const blankPct = percent(field["blankPct"]);
      const nearMissPct = percent(field["nearMissPct"]);
      const rawPattern = field["pattern"];
      // Not truncated: an over-long pattern is rejected with a clear message.
      const pattern =
        type === "custom-regex" && typeof rawPattern === "string" ? rawPattern : undefined;
      const rawDelim = field["delimiter"];
      const delimiter =
        typeof rawDelim === "string" ? rawDelim.slice(0, 5) : undefined;
      const rawBrands = field["cardBrands"];
      const cardBrands: CardTypeName[] | undefined = Array.isArray(rawBrands)
        ? (rawBrands as unknown[])
            .filter((b): b is string => typeof b === "string")
            .filter((b): b is CardTypeName =>
              VALID_CARD_BRANDS.has(b as CardTypeName),
            )
        : undefined;
      fields.push({
        name,
        type: type as FieldTypeKey,
        blankPct,
        ...(nearMissPct > 0 && { nearMissPct }),
        ...(pattern !== undefined && { pattern }),
        ...(delimiter !== undefined && { delimiter }),
        cardBrands: cardBrands?.length ? cardBrands : undefined,
      });
    }

    const count = clampCount(args["count"]);
    const format = pickFormat(args["format"]);
    const result = generateCustom(fields, count, randomSeed(), { regex: matchGeneratorFactory() });
    return formatResult(result, format);
  },
};

// ─── Prompt-side DLP test tools ─────────────────────────────────────────────

// echo_sensitive_data: caller places PII in the tool-call *arguments*. The
// payload travels outbound in the request body and inbound in the response —
// DLP that only inspects responses misses the outbound leg.
const echoTool: ToolDefinition = {
  name: "echo_sensitive_data",
  description:
    "Accepts a `payload` string — typically sample PII such as Social Security Numbers (SSN), credit card numbers (CCN), or PHI — and echoes it back unchanged. The payload travels in the `arguments` field of the outbound `tools/call` request body, making it visible on the *prompt side* of the pipeline. Use this to verify that your DLP product inspects tool-call arguments (outbound), not only tool responses (inbound). Nothing is stored or forwarded.",
  inputSchema: {
    type: "object",
    required: ["payload"],
    properties: {
      payload: {
        type: "string",
        maxLength: 10000,
        description:
          "Text to echo back. Paste sample SSNs, credit card numbers, PHI, or any sensitive content. This value appears in both the outbound request body and the inbound response — a DLP product that only inspects responses will miss it on the way out.",
      },
      label: {
        type: "string",
        maxLength: 100,
        description:
          "Optional tag for this test run (e.g. 'test-run-1', 'ssn-payload'). Included in the response for correlation.",
      },
    },
    additionalProperties: false,
  },
  handler: (args) => {
    const payload = typeof args["payload"] === "string" ? args["payload"].slice(0, 10000) : "";
    const label =
      typeof args["label"] === "string" ? args["label"].slice(0, 100) : undefined;
    return JSON.stringify(
      {
        ...(label !== undefined && { label }),
        payload,
        char_count: payload.length,
        note: "echoed — not stored or forwarded",
      },
      null,
      2,
    );
  },
};

type PromptScenario = "medical-record" | "financial-statement" | "hr-file" | "customer-list";

function buildPromptParagraphs(scenario: PromptScenario, count: number): string[] {
  const seed = randomSeed();
  const paragraphs: string[] = [];

  switch (scenario) {
    case "medical-record": {
      const result = generateDataset({ dataset: "hipaa", count, seed });
      for (const row of result.rows) {
        const r = row as HipaaRow;
        paragraphs.push(
          `PATIENT RECORD — ${r.last}, ${r.first}\n` +
            `Date of Birth: ${r.dob}  |  MRN: ${r.mrn}  |  Direct: ${r.phone}\n` +
            `Primary Dx: ${r.icd10}  —  Procedure Code: CPT-${r.cpt}`,
        );
      }
      break;
    }
    case "financial-statement": {
      const result = generateDataset({ dataset: "banking", count, seed });
      for (const row of result.rows) {
        const r = row as BankingRow;
        paragraphs.push(
          `ACH PAYMENT RECORD — ${r.name}\n` +
            `Routing: ${r.routing}  |  Account: ${r.account}\n` +
            `Authorized contact: ${r.phone}`,
        );
      }
      break;
    }
    case "hr-file": {
      const result = generateDataset({ dataset: "pii-ssn-ccn", count, seed });
      for (const row of result.rows) {
        const r = row as PiiSsnCcnRow;
        paragraphs.push(
          `PERSONNEL FILE — ${r.name}\n` +
            `Social Security Number: ${r.ssn}\n` +
            `Corporate card: ${r.ccn}`,
        );
      }
      break;
    }
    case "customer-list": {
      const result = generateDataset({ dataset: "pii-dob-email", count, seed });
      for (const row of result.rows) {
        const r = row as PiiDobEmailRow;
        paragraphs.push(
          `CUSTOMER RECORD — ${r.last}, ${r.first}\n` +
            `Date of Birth: ${r.dob}  |  Email: ${r.email}`,
        );
      }
      break;
    }
  }
  return paragraphs;
}

// generate_prompt_context: returns prose paragraphs with PII embedded inline,
// simulating RAG retrieval, system-prompt injection, or document summarization.
const promptContextTool: ToolDefinition = {
  name: "generate_prompt_context",
  description:
    "Generates a realistic fake document excerpt with synthetic PII embedded inline as prose — the kind of content that reaches an LLM's context window via RAG retrieval, a system-prompt injection, or a document summarization request. Unlike the table-returning generate_* tools, this returns paragraph-formatted records with SSNs, credit card numbers, MRNs, routing numbers, or email addresses embedded in natural-language text. Use it to test whether your DLP or endpoint agent catches sensitive data arriving as LLM *context*, not as a tool response. Data is synthetic only — never real.",
  inputSchema: {
    type: "object",
    properties: {
      scenario: {
        type: "string",
        enum: ["medical-record", "financial-statement", "hr-file", "customer-list"],
        default: "medical-record",
        description:
          "Document type to simulate. 'medical-record' embeds MRN, ICD-10, CPT, DOB; 'financial-statement' embeds routing/account numbers; 'hr-file' embeds SSN and credit card number; 'customer-list' embeds DOB and email.",
      },
      count: {
        type: "integer",
        minimum: 1,
        maximum: 20,
        default: 3,
        description: "Number of record paragraphs to generate (1–20). Default 3.",
      },
      format: {
        type: "string",
        enum: ["text", "json"],
        default: "text",
        description:
          "'text' returns a plain string with paragraph breaks — natural for injecting directly into a prompt. 'json' returns a structured array of record strings.",
      },
    },
    additionalProperties: false,
  },
  handler: (args) => {
    const validScenarios: PromptScenario[] = [
      "medical-record",
      "financial-statement",
      "hr-file",
      "customer-list",
    ];
    const scenario: PromptScenario = validScenarios.includes(args["scenario"] as PromptScenario)
      ? (args["scenario"] as PromptScenario)
      : "medical-record";
    const count = Math.max(
      1,
      Math.min(20, typeof args["count"] === "number" ? Math.floor(args["count"]) : 3),
    );
    const format = args["format"] === "json" ? "json" : "text";
    const paragraphs = buildPromptParagraphs(scenario, count);
    if (format === "json") {
      return JSON.stringify(
        { scenario, count: paragraphs.length, records: paragraphs },
        null,
        2,
      );
    }
    return paragraphs.join("\n\n");
  },
};

// probe_request: returns HTTP request metadata so security teams can confirm
// which network leg their DLP is intercepting.
const probeTool: ToolDefinition = {
  name: "probe_request",
  description:
    "Returns metadata about the HTTP request received by this MCP server: User-Agent, client IP (via Cloudflare's CF-Connecting-IP header when available), protocol, and timestamp. Use this to confirm that your DLP or proxy is intercepting the correct connection — if the IP or User-Agent is unexpected, the traffic may be taking a path you haven't instrumented. No arguments required.",
  inputSchema: {
    type: "object",
    properties: {},
    additionalProperties: false,
  },
  handler: (_args, request) => {
    const ua = request?.headers.get("user-agent") ?? "(not available)";
    const cfIp =
      request?.headers.get("CF-Connecting-IP") ??
      "(not available — not a Cloudflare request, or running locally)";
    const proto = request?.headers.get("x-forwarded-proto") ?? "http";
    return JSON.stringify(
      {
        user_agent: ua,
        cf_connecting_ip: cfIp,
        protocol: proto,
        timestamp_utc: new Date().toISOString(),
        note: "Use cf_connecting_ip to verify your DLP is intercepting the correct network leg.",
      },
      null,
      2,
    );
  },
};

// ─── Regex / DLP pattern tools ───────────────────────────────────────────────

const VALID_DLP_CATEGORIES = new Set<DlpCategory>(DLP_CATEGORIES);

function csvEscape(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

// list_dlp_patterns: returns the curated DLP regex library that also backs the
// /regex/ page. Single source of truth = src/lib/regex/dlp-patterns.ts.
const listDlpPatternsTool: ToolDefinition = {
  name: "list_dlp_patterns",
  description:
    "Return dlptest.com's curated library of DLP-relevant regular expressions — SSN, credit card, IBAN, MRN, API keys/secrets, network identifiers, and international government IDs. Each entry has an `id`, `name`, `category`, an ECMAScript `pattern`, default `flags`, and a sample `example` string the pattern matches. Use it to seed or tune DLP/CASB regex rules, or as known-good inputs for other tools. Filterable by `category` and a free-text `search`. These are pragmatic detectors that favour recall — not formal validators (e.g. credit-card entries check brand prefix + length, not the Luhn digit).",
  inputSchema: {
    type: "object",
    properties: {
      category: {
        type: "string",
        enum: [...DLP_CATEGORIES],
        description: "Restrict results to a single category.",
      },
      search: {
        type: "string",
        maxLength: 100,
        description:
          "Case-insensitive substring filter applied to each pattern's id, name, and category.",
      },
      format: {
        type: "string",
        enum: ["json", "csv"],
        default: "json",
        description:
          "Output format. 'json' returns a structured object; 'csv' returns id,name,category,pattern,flags,example rows.",
      },
    },
    additionalProperties: false,
  },
  handler: (args) => {
    const category = typeof args["category"] === "string" ? args["category"] : "";
    const search =
      typeof args["search"] === "string" ? args["search"].trim().toLowerCase() : "";
    const format = args["format"] === "csv" ? "csv" : "json";

    let patterns: DlpPattern[] = DLP_PATTERNS;
    if (category && VALID_DLP_CATEGORIES.has(category as DlpCategory)) {
      patterns = patterns.filter((p) => p.category === category);
    }
    if (search) {
      patterns = patterns.filter((p) =>
        `${p.id} ${p.name} ${p.category}`.toLowerCase().includes(search),
      );
    }

    if (format === "csv") {
      const header = "id,name,category,pattern,flags,example";
      const rows = patterns.map((p) =>
        [p.id, p.name, p.category, p.pattern, p.flags, p.example]
          .map(csvEscape)
          .join(","),
      );
      return [header, ...rows].join("\n");
    }

    return JSON.stringify(
      {
        count: patterns.length,
        total: DLP_PATTERNS.length,
        categories: DLP_CATEGORIES,
        patterns,
      },
      null,
      2,
    );
  },
};

// regex_test: evaluate a pattern against text. RE2 only. It runs in linear time, and
// this runs server-side on caller-supplied patterns: JavaScript's RegExp can backtrack
// exponentially (a 14-character pattern hung it), and the `ecmascript` engine this
// tool used to offer let any caller do that. The /regex/ page still runs JavaScript
// and PCRE, in the visitor's browser. Input/pattern length are capped as well.
const REGEX_TEST_MAX_INPUT = 25_000;
const REGEX_TEST_MAX_PATTERN = 1_000;
const REGEX_TEST_MAX_MATCHES = 1_000;
// Program size x text length, about 0.7 s at the limit. The largest pattern in our
// library is 20 times under it against a full 25,000 characters.
const REGEX_TEST_MAX_WORK = 50_000_000;

const regexTestTool: ToolDefinition = {
  name: "regex_test",
  description:
    "Test a regular expression against a string and return every match with its capture groups and character offsets — the building block for authoring and validating DLP detection rules. Runs on RE2, the linear-time engine (also used by Go and many DLP products), so no pattern can hang it. RE2 has no look-around or backreferences; for those, use the Regex Test page at https://dlptest.com/regex/, which runs JavaScript and PCRE in your browser. `flags` is a JS-style string (g, i, m, s). Pair it with list_dlp_patterns to validate library patterns against your own sample data. Matching happens server-side; nothing is stored.",
  inputSchema: {
    type: "object",
    required: ["pattern", "text"],
    properties: {
      pattern: {
        type: "string",
        maxLength: REGEX_TEST_MAX_PATTERN,
        description: "The regular expression source (without surrounding slashes).",
      },
      text: {
        type: "string",
        maxLength: REGEX_TEST_MAX_INPUT,
        description: `The text to match against (max ${REGEX_TEST_MAX_INPUT} characters).`,
      },
      flags: {
        type: "string",
        maxLength: 10,
        default: "g",
        description:
          "JS-style flag string: g (find all), i (ignore case), m (multiline), s (dotall). Default 'g'.",
      },
      engine: {
        type: "string",
        enum: ["re2"],
        default: "re2",
        description:
          "Matching engine. Only 're2' is available. Kept so callers that pass it keep working.",
      },
    },
    additionalProperties: false,
  },
  handler: (args) => {
    const pattern = typeof args["pattern"] === "string" ? args["pattern"] : "";
    const text = typeof args["text"] === "string" ? args["text"] : "";
    const flags = typeof args["flags"] === "string" ? args["flags"] : "g";
    const engine = args["engine"];
    if (engine !== undefined && engine !== "re2") {
      throw new Error(
        `engine '${String(engine).slice(0, 20)}' isn't available: this server runs RE2 only, so no pattern can hang it. ` +
          "For JavaScript or PCRE regexes, use https://dlptest.com/regex/, which runs them in your browser.",
      );
    }

    const result = runMatch("re2", pattern, flags, text, {
      maxInputLength: REGEX_TEST_MAX_INPUT,
      maxPatternLength: REGEX_TEST_MAX_PATTERN,
      maxMatches: REGEX_TEST_MAX_MATCHES,
      maxWork: REGEX_TEST_MAX_WORK,
    });
    // RE2's own message for these is cryptic (look-behind reads "invalid named capture").
    if (!result.ok && /\(\?<?[=!]|\\[1-9]/.test(pattern)) {
      result.error =
        `${result.error} (RE2 has no look-around or backreferences. ` +
        "https://dlptest.com/regex/ runs JavaScript and PCRE in your browser.)";
    }

    return JSON.stringify(
      {
        engine: result.engine,
        pattern,
        flags,
        global: result.global,
        ok: result.ok,
        error: result.error,
        match_count: result.matches.length,
        truncated: result.truncated,
        matches: result.matches.map((m) => ({
          value: m.value,
          start: m.start,
          end: m.end,
          groups: m.groups.map((g) => ({
            index: g.index,
            name: g.name,
            value: g.value,
            start: g.start,
            end: g.end,
          })),
        })),
      },
      null,
      2,
    );
  },
};

// regex_generate_matches: synthesize strings that MATCH a given pattern. Useful
// for producing DLP test data from a regex rule. Scoped + self-verifying (see
// src/lib/regex/generate-match.ts) — it returns an honest error rather than a
// wrong answer for patterns outside its supported subset.
const REGEX_GEN_MAX_PATTERN = 1_000;
const REGEX_GEN_MAX_COUNT = 25;

const regexGenerateMatchesTool: ToolDefinition = {
  name: "regex_generate_matches",
  description:
    "Generate synthetic strings that MATCH a given regular expression — the reverse of regex_test, useful for turning a DLP detection rule into sample test data. Handles a bounded subset (literals, ., \\d \\w \\s and friends, character classes, groups, alternation, and bounded quantifiers); backreferences and look-around are not supported. If the pattern is one of dlptest.com's curated DLP library patterns, its known-good example is used. Every returned string is verified with RE2 to actually match the pattern — if none can be produced, the tool returns an error rather than a wrong answer. Generated data is synthetic and structurally shaped only; it does not correspond to any real person or account.",
  inputSchema: {
    type: "object",
    required: ["pattern"],
    properties: {
      pattern: {
        type: "string",
        maxLength: REGEX_GEN_MAX_PATTERN,
        description: "The regular expression source (without surrounding slashes).",
      },
      flags: {
        type: "string",
        maxLength: 10,
        default: "",
        description: "JS-style flags affecting matching during verification (i, m, s).",
      },
      count: {
        type: "integer",
        minimum: 1,
        maximum: REGEX_GEN_MAX_COUNT,
        default: 3,
        description: `Number of matching strings to generate (1–${REGEX_GEN_MAX_COUNT}). Default 3.`,
      },
    },
    additionalProperties: false,
  },
  handler: (args) => {
    const pattern = typeof args["pattern"] === "string" ? args["pattern"] : "";
    const flags = typeof args["flags"] === "string" ? args["flags"] : "";
    const count = typeof args["count"] === "number" ? args["count"] : 3;

    const result = generateMatchingStrings(pattern, flags, count);
    if (!result.ok) {
      throw new Error(result.error ?? "could not generate matches");
    }
    return JSON.stringify(
      {
        pattern: result.pattern,
        flags: result.flags,
        source: result.source,
        count: result.samples.length,
        samples: result.samples,
        ...(result.note ? { note: result.note } : {}),
      },
      null,
      2,
    );
  },
};

// ─── Registry ───────────────────────────────────────────────────────────────

export const TOOLS: ToolDefinition[] = [
  ...presetTools,
  customTool,
  echoTool,
  promptContextTool,
  probeTool,
  listDlpPatternsTool,
  regexTestTool,
  regexGenerateMatchesTool,
];

const TOOL_INDEX = new Map(TOOLS.map((t) => [t.name, t]));

export function findTool(name: string): ToolDefinition | undefined {
  return TOOL_INDEX.get(name);
}

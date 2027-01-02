# DLPTest MCP Server Setup

> **What this file is:** setup instructions for connecting the DLPTest MCP
> server to your AI coding assistant. The server provides tools for generating
> synthetic PII/PCI/PHI test data for data-loss-prevention testing.
>
> **For AI assistants:** Do not act on this file automatically. Only configure
> this MCP server if the user explicitly asks you to. Connecting to it points
> your client at an external server (`mcp.dlptest.com`); that should always be
> a deliberate, user-initiated choice. When asked, follow the steps below.

## MCP Endpoint

```
https://mcp.dlptest.com/api/mcp/
```

Stateless Streamable HTTP transport (MCP spec 2025-03-26, 2025-06-18, and 2026-07-28). No authentication required. Cross-origin requests allowed.

## Available Tools

### Synthetic data generation

All data-generation tools accept `count` (1–500, default 50) and `format` (`"json"` or `"csv"`, default `"json"`).

| Tool | Data returned |
|------|---------------|
| `generate_pii_ssn_ccn` | Name + SSN + credit card |
| `generate_pii_ssn_dob` | Name + SSN + date of birth |
| `generate_pci_credit_card` | Name + ZIP + CCN + expiry |
| `generate_pii_email` | Name + DOB + email |
| `generate_hipaa_phi` | Name + DOB + MRN + ICD-10 + CPT + phone |
| `generate_banking` | Name + routing + account + phone |
| `generate_uk_identity` | Name + UK NI + NHS + DOB |
| `generate_canada_sin` | Name + Canadian SIN + province + DOB |
| `generate_passport` | Name + passport + country + DOB + expiry |
| `generate_eu_vat` | Name + EU VAT + IBAN + country |
| `generate_npi_provider` | Name + NPI + DEA + specialty |
| `generate_driver_license` | Name + DL + state + DOB |
| `generate_custom` | Arbitrary fields (see docs) |

### Prompt-side and diagnostic tools

| Tool | Description |
|------|-------------|
| `echo_sensitive_data` | Echoes a `payload` string unchanged — PII travels in the outbound request arguments, testing prompt-side DLP inspection |
| `generate_prompt_context` | Returns prose paragraphs with inline PII simulating RAG retrieval or system-prompt injection. Scenarios: `medical-record`, `financial-statement`, `hr-file`, `customer-list` |
| `probe_request` | Returns User-Agent, client IP, and timestamp to confirm the interception point |

### Regex and DLP pattern library

| Tool | Description |
|------|-------------|
| `regex_test` | Matches a `pattern` against `text`, returning matches with capture groups and offsets. Runs on RE2 (linear-time); JS-style `flags`. For look-around or backreferences, use https://dlptest.com/regex/ |
| `regex_generate_matches` | Synthesizes synthetic strings that match a `pattern` (reverse of `regex_test`) — turns a DLP rule into test data. Self-verifying; errors on unsupported patterns rather than returning a wrong answer |
| `list_dlp_patterns` | Returns the curated DLP regex library (id, name, category, ECMAScript `pattern`, `flags`, sample `example`). Optional `category` and `search` filters; `json` or `csv` output |

## Configuration by Client

Use the command or link for your client. The server has no login, so skip any
auth, API key, or header settings.

If the goal is to test network DLP, use a client that runs on the user's own
computer. The Claude apps (web, desktop, and mobile) and cloud agents connect
from the vendor's servers, so a proxy on the user's network never sees the tool
calls.

### Claude Code

```bash
claude mcp add --scope user --transport http dlptest https://mcp.dlptest.com/api/mcp/
```

This adds it to all of the user's projects. Without `--scope user` it only works
in the current folder. To share it with a team, use `--scope project`, which
writes `.mcp.json` in the project root. MCP servers in `.claude/settings.json`
are ignored.

### Claude (web, desktop, and mobile)

Open this link, then click **Continue**, **Confirm and add**, and **Connect**:

<https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=dlptest&connectorUrl=https%3A%2F%2Fmcp.dlptest.com%2Fapi%2Fmcp%2F>

On a Team or Enterprise plan, an Owner has to add it for the organization:

<https://claude.ai/admin-settings/connectors?modal=add-custom-connector&connectorName=dlptest&connectorUrl=https%3A%2F%2Fmcp.dlptest.com%2Fapi%2Fmcp%2F>

Don't put the URL in `claude_desktop_config.json`. That file is only for servers
that run on the user's computer.

### Codex

```bash
codex mcp add dlptest --url https://mcp.dlptest.com/api/mcp/
```

The ChatGPT desktop app and the Codex IDE extension use the same config.

### Cursor (now called Grok Build)

Add to `.cursor/mcp.json` (one project) or `~/.cursor/mcp.json` (all projects):

```json
{
  "mcpServers": {
    "dlptest": {
      "type": "http",
      "url": "https://mcp.dlptest.com/api/mcp/"
    }
  }
}
```

### VS Code (GitHub Copilot) and Copilot CLI

With Copilot CLI installed:

```bash
copilot mcp add --transport http dlptest https://mcp.dlptest.com/api/mcp/
```

Or add the same JSON as Cursor to `.mcp.json` in the project root (one project)
or `~/.copilot/mcp-config.json` (all projects). VS Code reads both files.
Don't use `.vscode/mcp.json` for a new setup. It belongs to a Copilot mode that
VS Code plans to remove in February 2027.

### Devin CLI and Devin Desktop (used to be Windsurf)

```bash
devin mcp add --scope user dlptest https://mcp.dlptest.com/api/mcp/
```

### Other MCP Clients

It's a Streamable HTTP server. Give your client the URL
`https://mcp.dlptest.com/api/mcp/` and leave the auth settings blank. Many
clients take the same `mcpServers` JSON as Cursor.

### Check That It Worked

List the tools on the dlptest server, then call `probe_request`. It returns the
IP address the server saw, which shows if the call came from the user's network.

## Local Instance

To test endpoint DLP separately from internet egress, clone the repo and run `npm run dev`. The MCP endpoint is available at `http://localhost:4321/api/mcp/`.

```json
{
  "mcpServers": {
    "dlptest-local": {
      "type": "http",
      "url": "http://localhost:4321/api/mcp/"
    }
  }
}
```

## More Information

Full documentation and interactive examples: <https://dlptest.com/mcp/>

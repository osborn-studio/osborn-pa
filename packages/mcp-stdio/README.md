# @osborn-pa/mcp (placeholder name)

A thin **stdio to HTTPS forwarder** for the OSBORN PA Agent Gateway. It lets any host that only speaks stdio MCP (Cursor, DeepSeek, WorkBuddy, desktop apps...) use the remote endpoint `https://osbornpa.com/api/mcp`.

It is deliberately dumb:

- reads newline-delimited JSON-RPC from stdin (the MCP stdio framing: one message per line, no `Content-Length` headers);
- POSTs each message **as-is** to `${PA_BASE_URL:-https://osbornpa.com}/api/mcp`;
- never parses tools, never caches, never writes the token (or anything) to disk;
- depends on nothing at runtime (Node 22+ `fetch` only). `@modelcontextprotocol/sdk` is a *dev* dependency used by the tests as an independent MCP client.

## Use

```sh
export PA_AGENT_TOKEN='<token from https://osbornpa.com/settings/agents>'
npx -y @osborn-pa/mcp            # or: osborn-pa-mcp
```

Host configuration (stdio):

```json
{ "command": "npx", "args": ["-y", "@osborn-pa/mcp"], "env": { "PA_AGENT_TOKEN": "<token>" } }
```

| Variable / flag | Meaning |
|---|---|
| `PA_AGENT_TOKEN` | **required**, exactly 43 base64url characters. Missing or malformed: exit code 2 with a message on stderr (the value is never echoed). |
| `PA_BASE_URL` | optional, default `https://osbornpa.com`. `https` only; plain `http` is accepted for `localhost`/`127.0.0.1`/`[::1]` so the bearer token is never sent in cleartext. No credentials, query or fragment. |
| `PA_REQUEST_TIMEOUT_MS` | optional per-request timeout, default 60000. |
| `--verbose`, `-v` | log method names and HTTP statuses to **stderr** (never the token, params or bodies). |
| `--help`, `--version` | banner and usage. |

stdout carries protocol messages only; every diagnostic goes to stderr.

## Wire behaviour

Request headers: `Content-Type: application/json`, `Accept: application/json`, `Authorization: Bearer <token>`, and `MCP-Protocol-Version: <negotiated>` on every request after a successful `initialize` (taken from that response's `result.protocolVersion`; not sent on `initialize` itself). Redirects are **not followed**, so the token cannot be replayed to another host.

| Gateway answer | stdout |
|---|---|
| 200 with a JSON body | the body, re-serialised onto one line (an `initialize` result also records the protocol version) |
| 202 (or 204), empty | **nothing** |
| 200 with a non-JSON body | JSON-RPC error `-32000`, `data.http_status: 200`, `data.code: "INVALID_RESPONSE"` |
| any other status (3xx, 400, 401, 403, 405, 406, 413, 429, 5xx, ...) | JSON-RPC error `{"jsonrpc":"2.0","id":<request id>,"error":{"code":-32000,"message":"<HTTP status text>","data":{"http_status":N, ...}}}` |
| network failure, DNS failure, connection refused | same error shape with `data.http_status: 0`, `data.code: "NETWORK_ERROR"` and `data.cause` (e.g. `ECONNREFUSED`) |
| timeout | `data.http_status: 0`, `data.code: "TIMEOUT"` |

`data` may also carry: `code` (the gateway's body `code`, e.g. `RATE_LIMITED`), `retry_after_s` (body field or `Retry-After`), `www_authenticate` (401), `hint` (401/403), `upstream` (an upstream JSON-RPC error object, e.g. the 400 for a batch).

Edge cases: an unparseable line gets a local `-32700` and is not forwarded; a failing **notification** or host **response** has no id to answer, so it produces nothing on stdout (a line on stderr instead); a *request* that unexpectedly gets 202 is answered with an error so the host never waits forever. Requests run concurrently and replies may interleave; each reply carries its own `id`. When stdin closes, in-flight requests finish before the process exits 0.

## Renaming

The published name lives in two places only: `name` in `package.json` and `PRODUCT_NAME` in `src/product.js` (the CLI banner). `test/product.test.js` fails if they differ, so a rename is a two-line change. The `bin` command name (`osborn-pa-mcp`) is separate.

## Relationship to `apps/knowledge-mcp`

`apps/knowledge-mcp` (`@osborn-pa/knowledge-mcp`, private) is the older stdio MCP **server**: it implements three tools itself (`osborn_knowledge_search`, `osborn_knowledge_save`, `osborn_knowledge_list_workspaces`) and talks to PA's `/api/knowledge/*` HTTP APIs directly with `OSBORN_KNOWLEDGE_URL` / `OSBORN_KNOWLEDGE_TOKEN`.

This package supersedes it for users with an **agent token**: the tools, scopes, limits, idempotency and audit all live in the gateway behind `/api/mcp` (one implementation for stdio, Claude Code, Codex and REST), and this forwarder contains none of that. `apps/knowledge-mcp` is left untouched for existing integrations that use the integration-token APIs; it is not deleted or modified by this work, and the two use different environment variables and tool names (`osborn_knowledge_*` versus `pa.*`).

## Tests

```sh
npm test --workspace @osborn-pa/mcp      # from the repository root
```

Spins up a local `http` stub of the gateway contract and drives the real CLI as a child process, plus an interop test using the official MCP SDK client. It also validates the plugin tree under `ops/plugins/` and scans it for token-like strings.

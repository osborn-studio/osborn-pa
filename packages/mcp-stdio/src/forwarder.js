// Protocol-agnostic stdio -> HTTP forwarder for the OSBORN PA Agent Gateway.
//
// Contract (spec 2026-10-23-pa-agent-gateway-mcp-design.md, sections 2 and 3.4):
//  * every JSON-RPC message read from stdin is POSTed verbatim to <base>/api/mcp;
//  * 200 -> the response body is written back as one line; 202 -> nothing is written;
//  * any other status, and any network failure, becomes a JSON-RPC error (-32000)
//    carrying data.http_status (0 for network failures);
//  * nothing is parsed beyond the envelope, cached, or written to disk, and the token is
//    never logged or emitted.

import { STATUS_CODES } from "node:http";

export const DEFAULT_BASE_URL = "https://osbornpa.com";
export const ENDPOINT_PATH = "/api/mcp";
export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export const JSONRPC_TRANSPORT_ERROR = -32000;
export const JSONRPC_PARSE_ERROR = -32700;
export const DEFAULT_TIMEOUT_MS = 60_000;

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const VERSION_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export class ConfigError extends Error {}

export function validateToken(token) {
  if (typeof token !== "string" || token.length === 0) {
    throw new ConfigError("PA_AGENT_TOKEN is not set. Create an agent token at /settings/agents and export it in the environment of this process.");
  }
  if (!TOKEN_PATTERN.test(token)) {
    // Never echo the value: it may be a mistyped real token.
    throw new ConfigError("PA_AGENT_TOKEN does not look like a PA agent token (expected 43 base64url characters: A-Z a-z 0-9 - _).");
  }
  return token;
}

export function resolveEndpoint(baseUrl) {
  const raw = baseUrl && baseUrl.trim() ? baseUrl.trim() : DEFAULT_BASE_URL;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError("PA_BASE_URL is not a valid URL.");
  }
  const local = LOCAL_HOSTS.has(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new ConfigError("PA_BASE_URL must use https (plain http is only accepted for localhost). The bearer token is never sent in cleartext.");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new ConfigError("PA_BASE_URL must not contain credentials, a query string or a fragment.");
  }
  const prefix = url.pathname.replace(/\/+$/, "");
  return `${url.origin}${prefix}${ENDPOINT_PATH}`;
}

function methodLabel(message) {
  if (Array.isArray(message)) return `batch[${message.length}]`;
  if (message && typeof message === "object" && typeof message.method === "string") return message.method;
  return "response";
}

// "request": has method + id (needs an answer). "notification": method, no id.
// "response": the host answering a server-initiated request (no method).
function classify(message) {
  if (Array.isArray(message)) return "batch";
  if (message && typeof message === "object") {
    const hasId = Object.prototype.hasOwnProperty.call(message, "id") && message.id !== undefined;
    if (typeof message.method === "string") return hasId ? "request" : "notification";
    if (hasId) return "response";
  }
  return "invalid";
}

function hintFor(status) {
  if (status === 401 || status === 403) {
    return "The agent token may be missing, expired, revoked or lack the required scope. Check PA_AGENT_TOKEN and /settings/agents.";
  }
  return undefined;
}

export function createForwarder({
  token,
  baseUrl,
  fetchImpl = globalThis.fetch,
  verbose = false,
  log = () => {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
  userAgent = "osborn-pa-mcp",
} = {}) {
  validateToken(token);
  const endpoint = resolveEndpoint(baseUrl);
  // Held in memory only; the only place the token is used is the Authorization header below.
  const authorization = `Bearer ${token}`;
  let protocolVersion = null;

  const scrub = (text) => (typeof text === "string" ? text.split(token).join("[redacted]") : text);
  const note = (text) => {
    if (verbose) log(scrub(text));
  };

  function transportError(id, status, message, extra = {}) {
    const data = { http_status: status };
    for (const [key, value] of Object.entries(extra)) if (value !== undefined) data[key] = value;
    return { jsonrpc: "2.0", id, error: { code: JSONRPC_TRANSPORT_ERROR, message, data } };
  }

  // A transport failure can only be reported to the host as a response when the message
  // was a request (or an unanswerable batch). Notifications and host responses carry no
  // id to answer, so the failure goes to stderr instead of stdout.
  function failure(kind, status, error) {
    if (kind === "notification" || kind === "response") {
      log(scrub(`dropped ${kind} (http ${status}): ${error.error.message}`));
      return null;
    }
    return error;
  }

  async function forward(raw, message) {
    const kind = classify(message);
    const label = methodLabel(message);
    const id = kind === "request" ? message.id : null;
    const started = Date.now();
    const headers = {
      "content-type": "application/json",
      accept: "application/json",
      authorization,
      "user-agent": userAgent,
    };
    // Sent on every request after a successful initialize (spec 2025-06-18, transport headers).
    if (protocolVersion && !(kind === "request" && message.method === "initialize")) {
      headers["mcp-protocol-version"] = protocolVersion;
    }

    let response;
    let text;
    try {
      response = await fetchImpl(endpoint, {
        method: "POST",
        headers,
        body: raw,
        // Never follow redirects: the Authorization header must not leave the configured host.
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
      text = await response.text();
    } catch (cause) {
      const timedOut = cause?.name === "TimeoutError" || cause?.name === "AbortError";
      const code = timedOut ? "TIMEOUT" : "NETWORK_ERROR";
      const detail = cause?.cause?.code || cause?.code;
      note(`<- network error ${code}${detail ? ` ${detail}` : ""} ${label}`);
      return failure(
        kind,
        0,
        transportError(id, 0, timedOut ? "Request timed out" : "Network error", {
          code,
          cause: typeof detail === "string" ? detail : undefined,
        }),
      );
    }

    const status = response.status;
    note(`<- ${status} ${label} (${Date.now() - started}ms)`);

    if (status === 202 || status === 204) {
      if (kind === "request") {
        return transportError(id, status, "Unexpected empty response to a request", { code: "EMPTY_RESPONSE" });
      }
      return null;
    }

    if (status === 200) {
      let body;
      try {
        body = JSON.parse(text);
      } catch {
        return failure(kind, 200, transportError(id, 200, "Invalid JSON in response", { code: "INVALID_RESPONSE" }));
      }
      if (body === null || typeof body !== "object") {
        return failure(kind, 200, transportError(id, 200, "Invalid JSON in response", { code: "INVALID_RESPONSE" }));
      }
      if (kind === "request" && message.method === "initialize") {
        const negotiated = body?.result?.protocolVersion;
        if (typeof negotiated === "string" && VERSION_PATTERN.test(negotiated)) protocolVersion = negotiated;
      }
      // Re-serialise: framing is one message per line, so a pretty-printed body must not leak newlines.
      return body;
    }

    // Everything else: 3xx (redirect not followed), 4xx, 5xx.
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    const code = parsed && typeof parsed.code === "string" && parsed.code.length <= 64 ? parsed.code : undefined;
    let retryAfter = parsed && typeof parsed.retry_after_s === "number" ? parsed.retry_after_s : undefined;
    if (retryAfter === undefined) {
      const header = Number(response.headers.get("retry-after"));
      if (Number.isFinite(header) && header >= 0 && response.headers.get("retry-after") !== null) retryAfter = header;
    }
    const upstream =
      parsed && parsed.error && typeof parsed.error === "object" && typeof parsed.error.message === "string"
        ? { code: parsed.error.code, message: String(parsed.error.message).slice(0, 500) }
        : undefined;
    const statusText = STATUS_CODES[status] || "Error";
    const message_ = status >= 300 && status < 400 ? `${statusText} (redirect not followed)` : statusText;
    return failure(
      kind,
      status,
      transportError(id, status, message_, {
        code,
        retry_after_s: retryAfter,
        www_authenticate: status === 401 ? response.headers.get("www-authenticate") ?? undefined : undefined,
        hint: hintFor(status),
        upstream,
      }),
    );
  }

  // Returns the object to write to stdout, or null for "write nothing".
  async function handleLine(line) {
    const raw = line.trim();
    if (raw === "") return null;
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      note("-> unparseable line (not forwarded)");
      return { jsonrpc: "2.0", id: null, error: { code: JSONRPC_PARSE_ERROR, message: "Parse error" } };
    }
    note(`-> ${methodLabel(message)}`);
    const out = await forward(raw, message);
    return out === null ? null : scrubObject(out, scrub);
  }

  return {
    endpoint,
    handleLine,
    get protocolVersion() {
      return protocolVersion;
    },
  };
}

// Only synthesised errors can contain our own strings; pass-through bodies are returned untouched.
function scrubObject(out, scrub) {
  if (out && out.error && out.error.code === JSONRPC_TRANSPORT_ERROR && out.error.data && "http_status" in out.error.data) {
    return JSON.parse(scrub(JSON.stringify(out)));
  }
  return out;
}

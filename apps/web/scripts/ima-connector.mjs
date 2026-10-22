#!/usr/bin/env node
// IMA → PA connector (cloud migration M5). Runs on the Mac after the IMA daily sync.
//
// Reads the sync state (_ima-kb-sync.json) written by the existing IMA sync, and posts each newly
// written article to PA's canonical ingest (/api/knowledge-save) with its IMA media id as the
// external identity. PA owns the canonical id and duplicate decisions; this connector only captures
// faithfully and keeps a local ledger of what it sent and what PA answered.
//
//   node apps/web/scripts/ima-connector.mjs --sync-dir "<IMA-KB dir>" [--dry-run] [--limit 20]
//     [--since <ISO time>] [--state-dir ~/.local/share/osborn-pa/ima-connector]
//     [--token-file ~/.config/osborn-pa/ima-connector.token] [--endpoint <url>] [--recheck-ingested]
//   node apps/web/scripts/ima-connector.mjs --seed-ledger <ids.txt>   (one media id per line, from PA)
//
// Profile mode (second-user phase 2): `--profile <name>` loads ~/.osborn/ima-connector/profiles/<name>.env
// (SYNC_DIR, STATE_DIR, TOKEN_FILE, LOG, EXPECTED_USER_ID, EXPECTED_KB_ID, optional LIMIT). Every run,
// before anything is uploaded, initialised or seeded, checks that the token belongs to EXPECTED_USER_ID
// with kind "ima_connector" (GET /api/api-token/whoami), that the sync state's kb_id is EXPECTED_KB_ID, and
// that the v2 ledger header is bound to the same user, KB and sync dir.
//   ima-connector.mjs --profile <name> [--dry-run] [--limit N] [--since ISO]
//   ima-connector.mjs --profile <name> init --empty          (create an empty v2 ledger, real write)
//   ima-connector.mjs --profile <name> --seed-ledger <ids.txt>
//   ima-connector.mjs whoami --token-file <f> [--expected-user-id <uuid>]
// Output and ledger carry only counts, ids, <=120-char titles and allowlisted codes: never response bodies.
//
// The token file holds the connector token (0600): PA accepts an ima_connector token only for channel
// "ima" items with an IMA media id, as the token's own user. It never belongs in a plist or the repository.
import { createHash, randomBytes } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildImaPayload } from "./import-ima-note.mjs";

export const STABILITY_MS = 10_000;
export const MAX_ATTEMPTS = 8;
const RETRY_BASE_MS = 10 * 60_000;
const RETRY_CAP_MS = 24 * 3600_000;
const REQUEST_TIMEOUT_MS = 60_000;
const MAX_ARTICLE_BYTES = 2 * 1024 * 1024; // PA's capture limit

/** A refusal with a stable, loggable code. Only codes and exit statuses ever reach the log. */
export class ConnectorError extends Error {
  constructor(code, exit = 2, detail = null) {
    super(code);
    this.code = code;
    this.exit = exit;
    this.detail = detail;
  }
}

/** Codes PA may answer with that are safe to log; anything else becomes "other". */
const PA_CODES = new Set([
  "CAPTURE_TOO_LARGE", "CAPTURE_UNAVAILABLE", "IDENTITY_REVIEW_REQUIRED", "IMA_CONNECTOR_SCOPE", "IMA_LEGACY_ONLY",
  "IMA_PAYLOAD_REQUIRED", "IMA_TOKEN_REQUIRED", "KNOWLEDGE_INGEST_PAUSED", "PRINCIPAL_CONFLICT",
]);
const safePaCode = (code) => (typeof code !== "string" ? null : PA_CODES.has(code) ? code : "other");
const safePaStatus = (status) =>
  typeof status !== "string" ? null : /^(saved|queued|duplicate[a-z_]{0,32})$/.test(status) ? status : "unknown";
const safePaId = (id) =>
  typeof id === "number" && Number.isSafeInteger(id)
    ? id
    : typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
      ? id
      : null;
/** Local titles only, bounded and free of control characters. */
export const safeTitle = (title) =>
  typeof title === "string" ? [...title.replace(/[\u0000-\u001f\u007f]/g, " ").trim()].slice(0, 120).join("") : "";

// ── pure functions ──────────────────────────────────────────────────────────

/** Split an IMA sync markdown file into its flat frontmatter and body. */
export function parseImaMarkdown(text) {
  if (!text.startsWith("---\n")) throw new Error("frontmatter_missing");
  const end = text.indexOf("\n---\n", 4);
  if (end < 0) throw new Error("frontmatter_unterminated");
  const meta = {};
  for (const line of text.slice(4, end).split("\n")) {
    const match = /^([A-Za-z_][A-Za-z0-9_]*):\s?(.*)$/.exec(line);
    if (!match) continue;
    let value = match[2].trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
      try {
        value = JSON.parse(value);
      } catch {
        value = value.slice(1, -1);
      }
    }
    meta[match[1]] = value;
  }
  return { meta, body: text.slice(end + 5) };
}

/** What a PA answer means for this article. */
export function classifyResponse(status, body) {
  const detail = { code: safePaCode(body?.code), paStatus: safePaStatus(body?.status), paId: safePaId(body?.canonical?.id) };
  if (status === null) return { outcome: "retry", ...detail };
  if (status >= 200 && status < 300) {
    if (detail.paStatus === "saved" || detail.paStatus === "queued") return { outcome: "ingested", ...detail };
    if (detail.paStatus?.startsWith("duplicate")) return { outcome: "duplicate", ...detail };
    return { outcome: "review", ...detail };
  }
  if (status === 401 || status === 403) return { outcome: "stop", ...detail };
  if (status === 408 || status === 425 || status === 429 || status >= 500) return { outcome: "retry", ...detail };
  return { outcome: "review", ...detail };
}

export function nextAttemptAt(attempts, now) {
  return now + Math.min(RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1), RETRY_CAP_MS);
}

/** Written articles (after `since`, when given) that are neither settled nor waiting for a retry. */
export function selectCandidates({ state, ledger, since, limit, now }) {
  const boundary = since == null ? Number.NEGATIVE_INFINITY : Date.parse(since);
  return Object.entries(state.items ?? {})
    .filter(([id, item]) => {
      if (item?.written !== true || typeof item.filename !== "string") return false;
      if (!(Date.parse(item.synced_at) >= boundary)) return false;
      const entry = ledger[id];
      return !entry || (entry.status === "retry" && entry.next_attempt_at <= now);
    })
    .map(([mediaId, item]) => ({ mediaId, filename: item.filename, syncedAt: item.synced_at, title: item.title }))
    .sort((a, b) => Date.parse(a.syncedAt) - Date.parse(b.syncedAt) || a.mediaId.localeCompare(b.mediaId))
    .slice(0, limit);
}

// ── local files ─────────────────────────────────────────────────────────────

export function readToken(path) {
  let info;
  try {
    info = statSync(path);
  } catch (error) {
    if (error.code === "ENOENT") throw new Error("token_file_missing");
    throw error;
  }
  if (info.mode & 0o077) throw new Error("token_file_not_private");
  const token = readFileSync(path, "utf8").trim();
  if (!token) throw new Error("token_empty");
  return token;
}

function writeJsonAtomic(path, value) {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 1)}\n`, { mode: 0o600 });
  renameSync(temp, path);
}

function acquireLock(stateDir) {
  const lock = join(stateDir, ".lock");
  try {
    closeSync(openSync(lock, "wx", 0o600));
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    let holder = null;
    try {
      holder = Number(readFileSync(lock, "utf8"));
    } catch {
      holder = null;
    }
    let alive = false;
    try {
      if (holder) process.kill(holder, 0);
      alive = Boolean(holder);
    } catch {
      alive = false;
    }
    if (alive || !holder) throw new Error("connector_already_running");
    unlinkSync(lock); // a crashed run left it behind
    closeSync(openSync(lock, "wx", 0o600));
  }
  writeFileSync(lock, String(process.pid));
  return () => {
    try {
      unlinkSync(lock);
    } catch {
      // already gone
    }
  };
}

// ── profile ─────────────────────────────────────────────────────────────────

const PROFILE_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const PROFILE_KEYS = ["SYNC_DIR", "STATE_DIR", "TOKEN_FILE", "LOG", "EXPECTED_USER_ID", "EXPECTED_KB_ID"];

/** Parse the KEY=VALUE profile env (shell quoting: '..', "..", bare; no expansion, nothing is executed). */
export function parseEnvFile(text) {
  const env = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!match) continue;
    const src = match[2];
    let value = "";
    for (let i = 0; i < src.length; ) {
      const ch = src[i];
      if (ch === "'") {
        const end = src.indexOf("'", i + 1);
        if (end < 0) throw new ConnectorError("profile_invalid", 2);
        value += src.slice(i + 1, end);
        i = end + 1;
      } else if (ch === '"') {
        i++;
        while (i < src.length && src[i] !== '"') {
          if (src[i] === "\\" && '"\\$`'.includes(src[i + 1] ?? "")) i++;
          value += src[i++];
        }
        if (src[i] !== '"') throw new ConnectorError("profile_invalid", 2);
        i++;
      } else if (/\s/.test(ch)) {
        break;
      } else {
        value += ch;
        i++;
      }
    }
    env[match[1]] = value;
  }
  return env;
}

export function profileDir(home = homedir()) {
  return join(home, ".osborn/ima-connector/profiles");
}

/** Load ~/.osborn/ima-connector/profiles/<name>.env. There is no default profile and no fallback path. */
export function loadProfile(name, { home = homedir() } = {}) {
  if (typeof name !== "string" || !PROFILE_NAME.test(name)) throw new ConnectorError("profile_invalid", 2);
  const file = join(profileDir(home), `${name}.env`);
  let info;
  let text;
  try {
    info = statSync(file);
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") throw new ConnectorError("profile_missing", 2);
    throw error;
  }
  if (info.mode & 0o022) throw new ConnectorError("profile_insecure", 2);
  const env = parseEnvFile(text);
  for (const key of PROFILE_KEYS) if (!env[key]) throw new ConnectorError("profile_key_missing", 2);
  for (const key of ["SYNC_DIR", "STATE_DIR", "TOKEN_FILE", "LOG"]) if (!env[key].startsWith("/")) throw new ConnectorError("profile_invalid", 2);
  const limit = env.LIMIT ? Number(env.LIMIT) : null;
  if (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > 200)) throw new ConnectorError("profile_invalid", 2);
  return {
    name,
    syncDir: env.SYNC_DIR,
    stateDir: env.STATE_DIR,
    tokenFile: env.TOKEN_FILE,
    log: env.LOG,
    expectedUserId: env.EXPECTED_USER_ID,
    expectedKbId: env.EXPECTED_KB_ID,
    limit,
  };
}

export const ledgerHeader = (profile) => ({
  bound_user_id: profile.expectedUserId,
  bound_kb_id: profile.expectedKbId,
  bound_sync_dir: profile.syncDir,
});

/** GET /api/api-token/whoami → { user_id, kind, label, token_id }. Only codes are thrown. */
export async function fetchWhoami({ endpoint, token, fetchImpl = fetch }) {
  const url = new URL("/api/api-token/whoami", endpoint).toString();
  let response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new ConnectorError("network", 4);
  }
  if (response.status === 401 || response.status === 403) throw new ConnectorError(`http_${response.status}`, 3);
  if (response.status < 200 || response.status >= 300) throw new ConnectorError(`http_${response.status}`, 4);
  let body;
  try {
    body = await response.json();
  } catch {
    throw new ConnectorError("whoami_invalid", 3);
  }
  if (typeof body?.user_id !== "string" || typeof body?.kind !== "string") throw new ConnectorError("whoami_invalid", 3);
  return {
    user_id: body.user_id,
    kind: body.kind,
    label: typeof body.label === "string" ? safeTitle(body.label).slice(0, 80) : null,
    token_id: typeof body.token_id === "string" || typeof body.token_id === "number" ? String(body.token_id).slice(0, 64) : null,
  };
}

export function assertTokenIdentity(who, expectedUserId) {
  if (expectedUserId !== undefined && who.user_id !== expectedUserId) throw new ConnectorError("token_user_mismatch", 3);
  if (who.kind !== "ima_connector") throw new ConnectorError("token_kind_mismatch", 3);
}

/**
 * Binding checks that run before any upload, `init --empty` or seeding: the token is this profile's
 * user's ima_connector token, and the sync folder belongs to the profile's KB. Returns the ledger header.
 */
export async function verifyBinding({ profile, endpoint, token, fetchImpl = fetch }) {
  assertTokenIdentity(await fetchWhoami({ endpoint, token, fetchImpl }), profile.expectedUserId);
  let state;
  try {
    state = JSON.parse(readFileSync(join(profile.syncDir, "_ima-kb-sync.json"), "utf8"));
  } catch {
    throw new ConnectorError("kb_mismatch", 3);
  }
  if (state?.kb_id !== profile.expectedKbId) throw new ConnectorError("kb_mismatch", 3);
  return ledgerHeader(profile);
}

// ── ledger (flat v1 for legacy runs, v2 with a bound header for profiles) ───

/** Entries of the ledger file (and whether it exists); a bound header must match a v2 file exactly. */
function loadLedger(path, header) {
  if (!existsSync(path)) return { entries: {}, exists: false, bootstrappedAt: null };
  const raw = JSON.parse(readFileSync(path, "utf8"));
  const v2 = raw?.version === 2 && raw.entries && typeof raw.entries === "object";
  if (header) {
    if (!v2) throw new ConnectorError("ledger_binding_mismatch", 3);
    for (const key of Object.keys(header)) if (raw[key] !== header[key]) throw new ConnectorError("ledger_binding_mismatch", 3);
    return { entries: raw.entries, exists: true, bootstrappedAt: raw.bootstrapped_at ?? null };
  }
  if (v2) throw new ConnectorError("ledger_binding_mismatch", 3);
  return { entries: raw, exists: true, bootstrappedAt: null };
}

function saveLedger(path, entries, header, bootstrappedAt) {
  writeJsonAtomic(path, header ? { version: 2, ...header, bootstrapped_at: bootstrappedAt, entries } : entries);
}

/** `init --empty`: create an empty bound ledger, only when there is none. Always a real write. */
export function initEmptyLedger({ stateDir, header, now = Date.now }) {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const release = acquireLock(stateDir);
  try {
    const ledgerPath = join(stateDir, "ledger.json");
    if (existsSync(ledgerPath)) throw new ConnectorError("ledger_exists", 2);
    saveLedger(ledgerPath, {}, header, new Date(now()).toISOString());
    return { status: "initialized" };
  } finally {
    release();
  }
}

/** Read an article only if it has not been modified within the stability window and stays unchanged. */
function readStable(path, now, stabilityMs) {
  let before;
  try {
    before = statSync(path);
  } catch (error) {
    if (error.code === "ENOENT") return { missing: true };
    throw error;
  }
  if (!before.isFile() || before.mtimeMs > now - stabilityMs) return { unstable: true };
  if (before.size > MAX_ARTICLE_BYTES) return { tooLarge: true };
  const bytes = readFileSync(path);
  const after = statSync(path);
  if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) return { unstable: true };
  return { bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
}

const MEDIA_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/;

/**
 * Mark media ids PA already holds (exported from PA, ids only) so the first run posts only new
 * articles. Existing ledger entries are never overwritten.
 */
export function seedLedger({ stateDir, ids, now = Date.now, header = null }) {
  const invalid = ids.filter((id) => !MEDIA_ID.test(id));
  if (invalid.length) throw new Error("seed_id_invalid");
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const release = acquireLock(stateDir);
  try {
    const ledgerPath = join(stateDir, "ledger.json");
    const { entries: ledger, bootstrappedAt } = loadLedger(ledgerPath, header);
    let seeded = 0;
    let kept = 0;
    const at = new Date(now()).toISOString();
    for (const id of new Set(ids)) {
      if (ledger[id]) {
        kept++;
        continue;
      }
      ledger[id] = { status: "duplicate", pa_status: "seeded", attempts: 0, seeded_at: at, updated_at: at };
      seeded++;
    }
    saveLedger(ledgerPath, ledger, header, bootstrappedAt ?? at);
    return { seeded, kept };
  } finally {
    release();
  }
}

// ── run ─────────────────────────────────────────────────────────────────────

export async function runConnector({
  syncDir,
  stateDir,
  endpoint,
  token,
  since = null,
  requireSeed = false,
  limit = 20,
  dryRun = false,
  recheckIngested = false,
  header = null,
  stabilityMs = STABILITY_MS,
  now = Date.now,
  fetchImpl = fetch,
}) {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const release = acquireLock(stateDir);
  const summary = {
    dry_run: dryRun, posted: 0, ingested: 0, duplicate: 0, retry: 0, review: 0, failed: 0,
    would_post: [], review_items: [], unstable: [], missing: [], changed_after_ingest: [], stopped: false, stop_reason: null,
    result: { inserted: [], duplicate: [], failed: [] }, titles: [],
  };
  try {
    const state = JSON.parse(readFileSync(join(syncDir, "_ima-kb-sync.json"), "utf8"));
    const ledgerPath = join(stateDir, "ledger.json");
    const loaded = loadLedger(ledgerPath, header);
    const ledger = loaded.entries;
    const bootstrappedAt = loaded.bootstrappedAt ?? new Date(now()).toISOString();
    // The ledger, seeded from PA's IMA ids, is what keeps the historical library from being re-sent;
    // a real run on an empty ledger without an explicit time boundary would post all of it. A bound
    // (v2) ledger counts as seeded once it exists: `init --empty` creates it for a user with no stock.
    const notSeeded = header ? !loaded.exists : Object.keys(ledger).length === 0;
    if (requireSeed && !dryRun && notSeeded) throw new Error("ledger_not_seeded");
    const folder = basename(syncDir);
    const save = () => {
      if (!dryRun) saveLedger(ledgerPath, ledger, header, bootstrappedAt);
    };

    if (recheckIngested) {
      for (const [id, entry] of Object.entries(ledger)) {
        const item = state.items?.[id];
        if (!item || (entry.status !== "ingested" && entry.status !== "duplicate")) continue;
        const read = readStable(join(syncDir, item.filename), now(), stabilityMs);
        // Seeded entries were never read by the connector, so there is no baseline to compare with.
        if (entry.sha256 && read.sha256 && read.sha256 !== entry.sha256) summary.changed_after_ingest.push(id);
      }
    }

    // The limit counts articles actually handled: missing or still-changing files are skipped
    // without using up the batch, so they cannot hold back the articles behind them.
    let handled = 0;
    for (const candidate of selectCandidates({ state, ledger, since, limit: Number.POSITIVE_INFINITY, now: now() })) {
      if (handled >= limit) break;
      const { mediaId, filename } = candidate;
      const entry = ledger[mediaId] ?? { first_seen_at: new Date(now()).toISOString(), attempts: 0 };
      let title = candidate.title;
      const settle = (status, fields) => {
        const category = status === "ingested" ? "inserted" : status === "duplicate" ? "duplicate" : "failed";
        ledger[mediaId] = { ...entry, ...fields, status, result: category, updated_at: new Date(now()).toISOString() };
        if (status === "review") summary.review_items.push({ id: mediaId, code: fields.pa_code ?? fields.last_error ?? null });
        summary.result[category].push(category === "failed" ? (fields.pa_code ?? fields.last_error ?? "unknown") : mediaId);
        if (category === "inserted") summary.titles.push(safeTitle(title));
        save();
      };
      if (filename.includes("/") || filename.includes("\\") || filename.startsWith(".")) {
        handled++;
        settle("review", { pa_code: "unsafe_filename" });
        summary.review++;
        continue;
      }
      const read = readStable(join(syncDir, filename), now(), stabilityMs);
      if (read.missing) {
        summary.missing.push(mediaId);
        continue;
      }
      if (read.unstable) {
        summary.unstable.push(mediaId);
        continue;
      }
      handled++;
      if (read.tooLarge) {
        settle("review", { pa_code: "article_too_large" });
        summary.review++;
        continue;
      }
      let meta;
      let body;
      try {
        ({ meta, body } = parseImaMarkdown(read.bytes.toString("utf8")));
      } catch (error) {
        settle("review", { pa_code: error.message, sha256: read.sha256 });
        summary.review++;
        continue;
      }
      title = meta.title || candidate.title;
      if (meta.media_id && meta.media_id !== mediaId) {
        settle("review", { pa_code: "media_id_mismatch", sha256: read.sha256 });
        summary.review++;
        continue;
      }
      const payload = buildImaPayload({
        id: mediaId,
        title: meta.title || candidate.title,
        url: meta.source_url,
        markdown: body.trim(),
        source_path: `${folder}/${filename}`,
        imported_at: meta.synced_at || candidate.syncedAt,
      });
      if (dryRun) {
        summary.would_post.push(mediaId);
        continue;
      }

      let status = null;
      let answer = null;
      let transportError = null;
      summary.posted++;
      try {
        const response = await fetchImpl(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        status = response.status;
        try {
          answer = await response.json();
        } catch {
          // A 2xx whose body never arrived may or may not have been saved; resending is safe because
          // PA dedupes by media id, so treat it as a transport failure rather than a review case.
          if (response.ok) {
            status = null;
            transportError = "network";
          }
        }
      } catch {
        transportError = "network";
      }
      const result = classifyResponse(status, answer);
      if (result.outcome === "stop") {
        summary.stopped = true;
        summary.stop_reason = `http_${status}`;
        break;
      }
      const attempts = (entry.attempts ?? 0) + 1;
      const common = {
        attempts, sha256: read.sha256, pa_status: result.paStatus, pa_id: result.paId, pa_code: result.code,
        last_error: transportError ?? (result.outcome === "retry" || result.outcome === "review" ? `http_${status}` : null),
      };
      if (result.outcome === "ingested" || result.outcome === "duplicate") {
        settle(result.outcome, { ...common, next_attempt_at: null });
        summary[result.outcome]++;
      } else if (result.outcome === "retry" && attempts < MAX_ATTEMPTS) {
        settle("retry", { ...common, next_attempt_at: nextAttemptAt(attempts, now()) });
        summary.retry++;
      } else if (result.outcome === "retry") {
        settle("failed", { ...common, next_attempt_at: null });
        summary.failed++;
      } else {
        settle("review", { ...common, next_attempt_at: null });
        summary.review++;
      }
    }
    return summary;
  } finally {
    release();
  }
}

// ── CLI ─────────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const args = { limit: null, since: null, dryRun: false, recheckIngested: false, command: null, empty: false };
  const usage = (detail) => new ConnectorError("usage", 2, detail);
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = () => {
      const next = argv[++i];
      if (next === undefined) throw usage(`missing value for ${flag}`);
      return next;
    };
    if (flag === "--sync-dir") args.syncDir = value();
    else if (flag === "--state-dir") args.stateDir = value();
    else if (flag === "--token-file") args.tokenFile = value();
    else if (flag === "--endpoint") args.endpoint = value();
    else if (flag === "--since") args.since = value();
    else if (flag === "--limit") args.limit = Number(value());
    else if (flag === "--profile") args.profile = value();
    else if (flag === "--expected-user-id") args.expectedUserId = value();
    else if (flag === "--dry-run") args.dryRun = true;
    else if (flag === "--recheck-ingested") args.recheckIngested = true;
    else if (flag === "--empty") args.empty = true;
    else if (flag === "--seed-ledger") args.seedFile = value();
    else if ((flag === "init" || flag === "whoami") && args.command === null) args.command = flag;
    else throw usage(`unknown argument ${String(flag).slice(0, 40)}`);
  }
  if (args.command === "init" && (!args.empty || !args.profile)) throw usage("init requires --profile and --empty");
  if (args.command === "whoami" && !args.tokenFile && !args.profile) throw usage("whoami requires --token-file or --profile");
  if (args.command === null && !args.profile && !args.syncDir && !args.seedFile) throw usage("--profile or --sync-dir is required");
  if (args.limit !== null && (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 200)) throw usage("--limit must be 1..200");
  if (args.since !== null && Number.isNaN(Date.parse(args.since))) throw usage("--since must be an ISO timestamp");
  return args;
}

const paEndpoint = (args) => {
  const base = process.env.OSBORN_PA_URL;
  const endpoint = args.endpoint ?? (base ? `${base.replace(/\/$/, "")}/api/knowledge-save` : null);
  if (!endpoint) throw new ConnectorError("usage", 2, "set --endpoint or OSBORN_PA_URL");
  return endpoint;
};

const emit = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);

/** The report a profile run logs: counts, ids, titles (<=120 chars) and allowlisted codes only. */
export function buildReport({ profile, runId, summary, at = new Date().toISOString() }) {
  const { inserted, duplicate, failed } = summary.result;
  return {
    at,
    profile,
    run_id: runId,
    dry_run: summary.dry_run,
    counts: { inserted: inserted.length, duplicate: duplicate.length, failed: failed.length },
    inserted,
    duplicate,
    failed,
    titles: summary.titles,
    would_post: summary.would_post,
    pending: { unstable: summary.unstable.length, missing: summary.missing.length },
    changed_after_ingest: summary.changed_after_ingest,
    stopped: summary.stopped,
    stop_reason: summary.stop_reason,
  };
}

async function mainWhoami(args) {
  const profile = args.profile ? loadProfile(args.profile) : null;
  if (profile && (args.tokenFile || args.syncDir || args.stateDir)) throw new ConnectorError("profile_override_forbidden", 2);
  const token = readToken(profile ? profile.tokenFile : args.tokenFile);
  const who = await fetchWhoami({ endpoint: paEndpoint(args), token });
  assertTokenIdentity(who, profile ? profile.expectedUserId : args.expectedUserId);
  emit(who);
}

async function mainProfile(args) {
  const profile = loadProfile(args.profile);
  // No fallback: a profile run takes every path from the profile, never from the command line.
  if (args.syncDir || args.stateDir || args.tokenFile) throw new ConnectorError("profile_override_forbidden", 2);
  const endpoint = paEndpoint(args);
  const token = readToken(profile.tokenFile);
  const header = await verifyBinding({ profile, endpoint, token });
  if (args.command === "init") {
    emit({ profile: profile.name, ...initEmptyLedger({ stateDir: profile.stateDir, header }) });
    return;
  }
  if (args.seedFile) {
    const ids = readFileSync(args.seedFile, "utf8").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    emit({ status: "seeded", profile: profile.name, ...seedLedger({ stateDir: profile.stateDir, ids, header }) });
    return;
  }
  const summary = await runConnector({
    syncDir: profile.syncDir, stateDir: profile.stateDir, endpoint, token, since: args.since,
    limit: args.limit ?? profile.limit ?? 20, requireSeed: args.since === null, dryRun: args.dryRun,
    recheckIngested: args.recheckIngested, header,
  });
  emit(buildReport({ profile: profile.name, runId: randomBytes(6).toString("hex"), summary }));
  process.exitCode = summary.stopped ? 3 : 0;
}

// Legacy (profile-less) flags stay for the deployed single-user connector until it migrates (P2-d).
async function mainLegacy(args) {
  const stateDir = args.stateDir ?? join(homedir(), ".local/share/osborn-pa/ima-connector");
  if (args.seedFile) {
    const ids = readFileSync(args.seedFile, "utf8").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    emit({ status: "seeded", ...seedLedger({ stateDir, ids }) });
    return;
  }
  const endpoint = paEndpoint(args);
  const token = args.dryRun ? "" : readToken(args.tokenFile ?? join(homedir(), ".config/osborn-pa/ima-connector.token"));
  const summary = await runConnector({
    syncDir: args.syncDir, stateDir, endpoint, token, since: args.since, limit: args.limit ?? 20,
    requireSeed: args.since === null, dryRun: args.dryRun, recheckIngested: args.recheckIngested,
  });
  emit({ at: new Date().toISOString(), ...summary });
  process.exitCode = summary.stopped ? 3 : 0;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.command === "whoami") return mainWhoami(args);
  if (args.profile) return mainProfile(args);
  return mainLegacy(args);
}

const LOGGABLE = new Set([
  "token_file_not_private", "token_file_missing", "token_empty", "connector_already_running", "ledger_not_seeded", "seed_id_invalid",
  "frontmatter_missing", "frontmatter_unterminated",
]);

/** What a failure may say in the log: a stable code, never a message, path, response or stack. */
export function refusalCode(error) {
  if (error instanceof ConnectorError) return error.code;
  return LOGGABLE.has(error?.message) ? error.message : "internal_error";
}

// Node resolves symlinks in import.meta.url but not in argv[1]; a release reached through a symlinked
// path (e.g. ~/Developer, /var -> /private/var) must still run main instead of exiting silently.
const isMain = (() => {
  try {
    return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})();

if (isMain) {
  main().catch((error) => {
    const refusal = { status: "refused", error: refusalCode(error) };
    if (error instanceof ConnectorError && error.code === "usage") refusal.detail = error.detail;
    process.stderr.write(`${JSON.stringify(refusal)}\n`);
    process.exitCode = error instanceof ConnectorError ? error.exit : 2;
  });
}

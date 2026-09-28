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
// The token file holds IMA_CONNECTOR_TOKEN (0600): PA accepts it only for channel "ima" items with an
// IMA media id, as the owner. It never belongs in a launchd plist or the repository.
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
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
  const detail = {
    code: typeof body?.code === "string" ? body.code : typeof body?.error === "string" ? body.error : null,
    paStatus: typeof body?.status === "string" ? body.status : null,
    paId: body?.canonical?.id ?? null,
  };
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
  const info = statSync(path);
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
export function seedLedger({ stateDir, ids, now = Date.now }) {
  const invalid = ids.filter((id) => !MEDIA_ID.test(id));
  if (invalid.length) throw new Error("seed_id_invalid");
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const release = acquireLock(stateDir);
  try {
    const ledgerPath = join(stateDir, "ledger.json");
    const ledger = existsSync(ledgerPath) ? JSON.parse(readFileSync(ledgerPath, "utf8")) : {};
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
    writeJsonAtomic(ledgerPath, ledger);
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
  stabilityMs = STABILITY_MS,
  now = Date.now,
  fetchImpl = fetch,
}) {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const release = acquireLock(stateDir);
  const summary = {
    dry_run: dryRun, posted: 0, ingested: 0, duplicate: 0, retry: 0, review: 0, failed: 0,
    would_post: [], review_items: [], unstable: [], missing: [], changed_after_ingest: [], stopped: false, stop_reason: null,
  };
  try {
    const state = JSON.parse(readFileSync(join(syncDir, "_ima-kb-sync.json"), "utf8"));
    const ledgerPath = join(stateDir, "ledger.json");
    const ledger = existsSync(ledgerPath) ? JSON.parse(readFileSync(ledgerPath, "utf8")) : {};
    // The ledger, seeded from PA's IMA ids, is what keeps the historical library from being re-sent;
    // a real run on an empty ledger without an explicit time boundary would post all of it.
    if (requireSeed && !dryRun && Object.keys(ledger).length === 0) throw new Error("ledger_not_seeded");
    const folder = basename(syncDir);
    const save = () => {
      if (!dryRun) writeJsonAtomic(ledgerPath, ledger);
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
      const settle = (status, fields) => {
        ledger[mediaId] = { ...entry, ...fields, status, updated_at: new Date(now()).toISOString() };
        if (status === "review") summary.review_items.push({ id: mediaId, code: fields.pa_code ?? fields.last_error ?? null });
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
        } catch (error) {
          // A 2xx whose body never arrived may or may not have been saved; resending is safe because
          // PA dedupes by media id, so treat it as a transport failure rather than a review case.
          if (response.ok) {
            status = null;
            transportError = error?.message ?? String(error);
          }
        }
      } catch (error) {
        transportError = error?.message ?? String(error);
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
  const args = { limit: 20, since: null, dryRun: false, recheckIngested: false };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = () => {
      const next = argv[++i];
      if (next === undefined) throw new Error(`missing value for ${flag}`);
      return next;
    };
    if (flag === "--sync-dir") args.syncDir = value();
    else if (flag === "--state-dir") args.stateDir = value();
    else if (flag === "--token-file") args.tokenFile = value();
    else if (flag === "--endpoint") args.endpoint = value();
    else if (flag === "--since") args.since = value();
    else if (flag === "--limit") args.limit = Number(value());
    else if (flag === "--dry-run") args.dryRun = true;
    else if (flag === "--recheck-ingested") args.recheckIngested = true;
    else if (flag === "--seed-ledger") args.seedFile = value();
    else throw new Error(`unknown argument ${flag}`);
  }
  if (!args.syncDir && !args.seedFile) throw new Error("--sync-dir is required");
  if (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 200) throw new Error("--limit must be 1..200");
  if (args.since !== null && Number.isNaN(Date.parse(args.since))) throw new Error("--since must be an ISO timestamp");
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const stateDir = args.stateDir ?? join(homedir(), ".local/share/osborn-pa/ima-connector");
  if (args.seedFile) {
    const ids = readFileSync(args.seedFile, "utf8").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    process.stdout.write(`${JSON.stringify({ status: "seeded", ...seedLedger({ stateDir, ids }) })}\n`);
    return;
  }
  const base = process.env.OSBORN_PA_URL;
  const endpoint = args.endpoint ?? (base ? `${base.replace(/\/$/, "")}/api/knowledge-save` : null);
  if (!endpoint) throw new Error("set --endpoint or OSBORN_PA_URL");
  const token = args.dryRun ? "" : readToken(args.tokenFile ?? join(homedir(), ".config/osborn-pa/ima-connector.token"));
  const summary = await runConnector({
    syncDir: args.syncDir, stateDir, endpoint, token, since: args.since, limit: args.limit,
    requireSeed: args.since === null, dryRun: args.dryRun, recheckIngested: args.recheckIngested,
  });
  process.stdout.write(`${JSON.stringify({ at: new Date().toISOString(), ...summary })}\n`);
  process.exitCode = summary.stopped ? 3 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`${JSON.stringify({ status: "refused", error: error.message })}\n`);
    process.exitCode = 2;
  });
}

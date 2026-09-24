import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { normalizeCaptureUrl } from '../app/api/lib/knowledge/capture-contract.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH = /^[0-9a-f]{64}$/;
const VERSION = 'legacy-saved-import-v1';
const required = (ok, message) => { if (!ok) throw new Error(message); };

async function invoke(rpc, name, args) {
  let response;
  try { response = await rpc(name, args); } catch { throw new Error('LEGACY_IMPORT_RPC_FAILED'); }
  // Only definite PostgreSQL input/constraint/permission failures prove rollback.
  // Proxy errors and response timeouts may follow a commit and stay uncertain.
  if (response?.error) throw new Error(/^(?:22[0-9A-Z]{3}|23[0-9A-Z]{3}|42501|P000[12])$/.test(response.error.code ?? '')
    ? 'LEGACY_IMPORT_SERVER_REJECTED' : 'LEGACY_IMPORT_RPC_FAILED');
  required(response && response.data, 'LEGACY_IMPORT_RPC_FAILED');
  return response.data;
}

export function validateManifest(manifest, { project, now = Date.now() }) {
  required(manifest?.version === VERSION && manifest.project === project && UUID.test(manifest.user_id), 'INVALID_IMPORT_MANIFEST');
  required(Number.isSafeInteger(manifest.capture_epoch) && manifest.capture_epoch >= 0, 'INVALID_IMPORT_MANIFEST');
  const age = now - Date.parse(manifest.created_at);
  required(Number.isFinite(age) && age >= -300000 && age <= 86400000, 'IMPORT_PLAN_EXPIRED');
  required(Array.isArray(manifest.rows) && manifest.rows.length <= 10000, 'INVALID_IMPORT_MANIFEST');
  const ids = new Set();
  for (const row of manifest.rows) {
    required(UUID.test(row.id) && HASH.test(row.source_hash) && !ids.has(row.id), 'INVALID_IMPORT_MANIFEST'); ids.add(row.id);
    required(['ready', 'review'].includes(row.state), 'INVALID_IMPORT_MANIFEST');
    if (row.state === 'ready') {
      if (row.identity_kind === 'body') required(row.source_type === 'note_clip' && typeof row.url === 'string'
        && row.url.startsWith('note:') && row.url_norm === null && HASH.test(row.body_hash), 'INVALID_IMPORT_MANIFEST');
      else required((row.identity_kind === undefined || row.identity_kind === 'url') && typeof row.url === 'string' && row.url.length <= 8192
        && row.url_norm === normalizeCaptureUrl(row.url), 'INVALID_IMPORT_MANIFEST');
    }
  }
  return manifest;
}

export async function planLegacyImport({ rpc, userId, project, now = Date.now() }) {
  required(UUID.test(userId) && typeof project === 'string' && project.startsWith('https://'), 'INVALID_IMPORT_TARGET');
  const rows = []; let after = null; let epoch;
  while (true) {
    const page = await invoke(rpc, 'knowledge_legacy_import_plan', { p_user: userId, p_after: after, p_limit: 100 });
    required(Number.isSafeInteger(page.capture_epoch) && page.capture_epoch >= 0 && Array.isArray(page.rows) && page.rows.length <= 100, 'INVALID_IMPORT_PLAN_RESPONSE');
    if (epoch !== undefined && epoch !== page.capture_epoch) throw new Error('CAPTURE_EPOCH_CHANGED');
    epoch = page.capture_epoch;
    for (const row of page.rows) {
      required(UUID.test(row.id) && HASH.test(row.source_hash) && (!after || row.id > after), 'INVALID_IMPORT_PLAN_RESPONSE');
      after = row.id;
      let urlNorm = null; let reason = null;
      const isNote = row.source_type === 'note_clip' && typeof row.url === 'string' && row.url.startsWith('note:');
      if (isNote) { if (!HASH.test(row.body_hash ?? '')) reason = 'legacy_note_body_missing'; }
      else {
        try { if (typeof row.url !== 'string' || row.url.length > 8192) throw new Error(); urlNorm = normalizeCaptureUrl(row.url); }
        catch { reason = 'unsupported_legacy_url'; }
      }
      rows.push({ id: row.id, source_hash: row.source_hash, url: row.url, url_norm: urlNorm,
        identity_kind: isNote ? 'body' : 'url', source_type: row.source_type ?? null, body_hash: isNote ? row.body_hash : null,
        already_imported: row.imported === true, state: reason ? 'review' : 'ready', reason });
    }
    required(rows.length <= 10000, 'IMPORT_PLAN_TOO_LARGE');
    if (page.rows.length < 100) break;
  }
  const groups = new Map();
  for (const row of rows) {
    const identity = row.identity_kind === 'body' && row.body_hash ? 'body:' + row.body_hash : row.url_norm ? 'url:' + row.url_norm : null;
    if (identity) groups.set(identity, [...(groups.get(identity) ?? []), row]);
  }
  for (const group of groups.values()) if (group.length > 1) for (const row of group) {
    row.state = 'review'; row.reason = row.identity_kind === 'body' ? 'exact_body_collision' : 'normalized_url_collision';
  }
  return validateManifest({ version: VERSION, project, user_id: userId, capture_epoch: epoch,
    created_at: new Date(now).toISOString(), rows }, { project, now });
}

export async function applyLegacyImport({ rpc, manifest, project, now = Date.now(), onResult = async () => {} }) {
  validateManifest(manifest, { project, now });
  const summary = { imported: 0, already_imported: 0, review: 0, conflict: 0, uncertain: 0 };
  for (const row of manifest.rows) {
    if (row.state !== 'ready') { summary.review++; await onResult({ id: row.id, status: 'review', code: row.reason }); continue; }
    let result;
    try {
      result = await invoke(rpc, 'knowledge_legacy_import_apply', { p_user: manifest.user_id,
        p_saved_id: row.id, p_source_hash: row.source_hash, p_url_norm: row.url_norm, p_capture_epoch: manifest.capture_epoch });
    } catch (error) {
      if (error.message === 'LEGACY_IMPORT_SERVER_REJECTED') {
        summary.conflict++; await onResult({ id: row.id, status: 'conflict', code: error.message }); break;
      }
      // An HTTP timeout may follow a successful commit. Stop; rerun the SAME
      // manifest to reconcile the immutable server receipt, never mint identity.
      summary.uncertain++; await onResult({ id: row.id, status: 'uncertain', code: 'LEGACY_IMPORT_RPC_FAILED' }); break;
    }
    if (result.ok === true && ['imported', 'already_imported'].includes(result.status) && UUID.test(result.item_id)) {
      summary[result.status]++; await onResult({ id: row.id, status: result.status, item_id: result.item_id });
    } else if (result.ok === false && typeof result.code === 'string' && /^[A-Z_]{1,80}$/.test(result.code)) {
      const needsReview = result.code.endsWith('_REVIEW_REQUIRED');
      summary[needsReview ? 'review' : 'conflict']++;
      await onResult({ id: row.id, status: needsReview ? 'review' : 'conflict', code: result.code });
      if (result.code === 'CAPTURE_EPOCH_CHANGED') break;
    } else throw new Error('INVALID_IMPORT_APPLY_RESPONSE');
  }
  return summary;
}

async function main() {
  const [mode, ...args] = process.argv.slice(2);
  required(['plan', 'apply'].includes(mode), 'USAGE_plan_or_apply');
  const options = {};
  for (const arg of args) {
    const match = /^--(user|manifest|out)=(.+)$/.exec(arg);
    required(match && !options[match[1]], 'INVALID_IMPORT_OPTIONS'); options[match[1]] = match[2];
  }
  required(options.out && (mode === 'plan' ? options.user && !options.manifest : options.manifest && !options.user), 'INVALID_IMPORT_OPTIONS');
  required(mode !== 'apply' || process.env.KNOWLEDGE_LEGACY_BACKFILL === 'apply', 'LEGACY_IMPORT_APPLY_DISABLED');
  const project = process.env.SUPABASE_URL; const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  required(project && key, 'LEGACY_IMPORT_CONFIG_REQUIRED');
  const { createClient } = await import('@supabase/supabase-js');
  const client = createClient(project, key, { auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(15000) }) } });
  const rpc = (name, params) => client.rpc(name, params);
  if (mode === 'plan') {
    const manifest = await planLegacyImport({ rpc, project, userId: options.user });
    await writeFile(options.out, JSON.stringify(manifest, null, 2), { flag: 'wx', mode: 0o600 });
    console.log(JSON.stringify({ operation: 'plan_only', rows: manifest.rows.length, review: manifest.rows.filter(x => x.state === 'review').length }));
  } else {
    const manifest = JSON.parse(await readFile(options.manifest, 'utf8'));
    validateManifest(manifest, { project });
    const report = { started_at: new Date().toISOString(), results: [] };
    // Reserve the report before any write. Do not overwrite an earlier run.
    await writeFile(options.out, JSON.stringify(report), { flag: 'wx', mode: 0o600 });
    const summary = await applyLegacyImport({ rpc, manifest, project, onResult: async result => {
      report.results.push(result); await writeFile(options.out, JSON.stringify(report, null, 2), { mode: 0o600 });
    } });
    report.summary = summary; await writeFile(options.out, JSON.stringify(report, null, 2), { mode: 0o600 });
    console.log(JSON.stringify(summary));
    if (summary.uncertain || summary.conflict || summary.review) process.exitCode = 2;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { const code = /^[A-Z_]{1,80}$/.test(error?.message ?? '') ? error.message : 'LEGACY_IMPORT_STOPPED'; console.error(code + '; inspect the private result manifest; no automatic retry'); process.exitCode = 1; });
}

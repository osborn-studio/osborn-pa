import { createWorkerPacing } from './worker-pacing.mjs';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { EXTRACTOR_VERSION, ExtractionTransientError, extractPublicArticle } from '../app/api/lib/knowledge/public-extractor.js';

export const DOMAINS = Object.freeze(['finance', 'biopharma', 'technology', 'socio-political', 'linguistics', 'mindset']);
const LANGUAGE = /^[a-z]{2,3}(-[A-Z][a-z]{3})?(-[A-Z]{2})?$/;
const LEASE_SECONDS = 120;
const HEARTBEAT_MS = 30000;

const bounded = (value, fallback, max) => {
  const n = value ?? fallback;
  if (!Number.isInteger(n) || n < 1) throw new Error('INVALID_WORKER_OPTIONS');
  return Math.min(n, max);
};

const uuid = value => typeof value === 'string'
  && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

function validateClaims(jobs, size) {
  if (!Array.isArray(jobs) || jobs.length > size) throw new Error('INVALID_EXTRACT_CLAIM');
  const ids = new Set(); const tokens = new Set();
  for (const job of jobs) {
    if (!job || job.kind !== 'extract' || !uuid(job.job_id) || !uuid(job.lease_token)) throw new Error('INVALID_EXTRACT_CLAIM');
    const id = job.job_id.toLowerCase(); const token = job.lease_token.toLowerCase();
    if (ids.has(id) || tokens.has(token)) throw new Error('INVALID_EXTRACT_CLAIM');
    ids.add(id); tokens.add(token);
  }
}

// Never propagate provider messages: they may contain body text or credentials.
async function invoke(rpc, name, args) {
  try {
    const response = await rpc(name, args);
    if (!response || response.error || response.data == null || response.data === false) throw new Error();
    return response.data;
  } catch {
    throw new Error('EXTRACT_RPC_FAILED');
  }
}

/** Apply explicit operator provenance; never infer domain, never relabel a page's declared language. */
export function applyProvenance(result, { domain = null, language = null } = {}) {
  if (domain !== null && !DOMAINS.includes(domain)) throw new Error('INVALID_DOMAIN');
  if (language !== null && !LANGUAGE.test(language)) throw new Error('INVALID_LANGUAGE');
  return { ...result, domain, language: language ?? result.language ?? null };
}

/** Shape check before the DB validates again; rejects anything that is not the pinned contract. */
export function validateResult(result) {
  const ok = result && typeof result === 'object' && result.extractor_version === EXTRACTOR_VERSION
    && ['complete', 'partial', 'blocked', 'failed'].includes(result.outcome)
    && typeof result.body_text === 'string' && /^[0-9a-f]{64}$/.test(result.body_hash || '')
    && ['markdown', 'text'].includes(result.format) && typeof result.original_title === 'string'
    && (result.language === null || LANGUAGE.test(result.language)) && (result.domain === null || DOMAINS.includes(result.domain))
    && (result.outcome === 'complete' ? result.reason_code === null && ['longform', 'short'].includes(result.article_format)
      : typeof result.reason_code === 'string' && result.article_format === undefined)
    && result.source_metadata && typeof result.source_metadata === 'object' && !Array.isArray(result.source_metadata);
  if (!ok) throw new Error('EXTRACT_RESULT_INVALID');
  return result;
}

async function processJob(rpc, job, { extract, provenance }) {
  const fence = { p_job_id: job.job_id, p_lease_token: job.lease_token };
  let lost = false; let stopped = false; let heartbeat; let transient = false;
  const renew = async () => {
    try { await invoke(rpc, 'knowledge_extract_job_renew', { ...fence, p_lease_seconds: LEASE_SECONDS }); }
    catch { lost = true; }
  };
  const timer = setInterval(() => {
    if (!stopped && !heartbeat) heartbeat = renew().finally(() => { heartbeat = undefined; });
  }, HEARTBEAT_MS);
  try {
    const input = await invoke(rpc, 'knowledge_extract_job_input', fence);
    if (lost) throw new Error('EXTRACT_LEASE_LOST');
    if (!input || input.kind !== 'extract' || typeof input.url !== 'string') throw new Error('EXTRACT_INPUT_INVALID');
    let result;
    try { result = await extract(input.url); }
    catch (error) { transient = error instanceof ExtractionTransientError; throw error; }
    result = validateResult(applyProvenance(result, provenance));
    stopped = true; clearInterval(timer);
    if (heartbeat) await heartbeat;
    if (lost) throw new Error('EXTRACT_LEASE_LOST');
    await renew();
    if (lost) throw new Error('EXTRACT_LEASE_LOST');
    await invoke(rpc, 'knowledge_extract_job_complete', { ...fence, p_result: result });
    return result.outcome;
  } catch {
    stopped = true; clearInterval(timer);
    if (heartbeat) await heartbeat;
    // Failure itself is fenced; an expired worker cannot move a new lease.
    try { await invoke(rpc, 'knowledge_extract_job_fail', { ...fence, p_error_code: transient ? 'EXTRACT_FETCH_FAILED' : 'EXTRACT_WORKER_FAILED' }); }
    catch { /* A subsequent claim will recover an expired lease. */ }
    return null;
  } finally {
    stopped = true; clearInterval(timer);
  }
}

export async function runExtractBatch({ rpc, extract = extractPublicArticle, concurrency = 1, batchSize = 5, domain = null, language = null, log = () => {}, afterPublish = null } = {}) {
  const width = bounded(concurrency, 2, 3);
  const size = Math.min(width, bounded(batchSize, 5, 5));
  const provenance = { domain, language };
  applyProvenance({}, provenance); // Fail before claiming if operator provenance is invalid.
  const jobs = await invoke(rpc, 'knowledge_extract_jobs_claim', { p_batch_size: size, p_lease_seconds: LEASE_SECONDS });
  validateClaims(jobs, size);
  let cursor = 0;
  const summary = { claimed: jobs.length, complete: 0, partial: 0, blocked: 0, failed: 0, retried: 0 };
  await Promise.all(Array.from({ length: Math.min(width, jobs.length) }, async () => {
    while (cursor < jobs.length) {
      const job = jobs[cursor++];
      const outcome = await processJob(rpc, job, { extract, provenance });
      if (outcome) summary[outcome] += 1; else summary.retried += 1;
      // A published body may complete a capture whose Brain analysis waited for it. Additive only:
      // the extraction outcome is final and this hook can never fail or retry the job.
      if (afterPublish && (outcome === 'complete' || outcome === 'partial')) {
        try { if ((await afterPublish(job))?.state === 'queued') summary.analysis_queued = (summary.analysis_queued || 0) + 1; }
        catch { /* never affects extraction */ }
      }
    }
  }));
  log(summary); // Aggregate counts only: no URLs, job IDs, tokens, bodies or RPC errors.
  return summary;
}

const sleep = async (ms, signal) => {
  try { await delay(ms, undefined, { signal }); }
  catch (error) { if (error.name !== 'AbortError') throw error; }
};

export async function runExtractWorker({ once = false, signal, sleep: pause = sleep, log = () => {}, ...options } = {}) {
  const nextDelay = createWorkerPacing();
  while (!signal?.aborted) {
    let summary = null;
    try { summary = await runExtractBatch({ batchSize: 1, ...options, log }); }
    catch {
      log({ error_code: 'EXTRACT_BATCH_FAILED' });
      if (once) throw new Error('EXTRACT_BATCH_FAILED');
    }
    if (once || signal?.aborted) break;
    await pause(nextDelay(summary), signal);
  }
}

export function parseOptions(args) {
  const options = { once: false, concurrency: 1, batchSize: 1, domain: null, language: null };
  for (const arg of args) {
    if (arg === '--once') options.once = true;
    else if (arg === '--continuous') options.once = false;
    else if (/^--concurrency=\d+$/.test(arg)) options.concurrency = bounded(Number(arg.split('=')[1]), 2, 3);
    else if (/^--batch=\d+$/.test(arg)) options.batchSize = bounded(Number(arg.split('=')[1]), 5, 5);
    else if (/^--domain=/.test(arg)) {
      const value = arg.slice('--domain='.length);
      if (!DOMAINS.includes(value)) throw new Error('INVALID_DOMAIN');
      options.domain = value;
    } else if (/^--language=/.test(arg)) {
      const value = arg.slice('--language='.length);
      if (!LANGUAGE.test(value)) throw new Error('INVALID_LANGUAGE');
      options.language = value;
    } else throw new Error('INVALID_WORKER_OPTIONS');
  }
  return options;
}

/** Explicit launch gate: outbound public-web fetching stays OFF unless the operator enables it. */
export function resolveConfig(env) {
  if (env.KNOWLEDGE_EXTRACT_WORKER !== 'public-web') throw new Error('EXTRACT_WORKER_DISABLED');
  const url = env.SUPABASE_URL; const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('EXTRACT_WORKER_CONFIG_REQUIRED');
  return { url, key };
}

async function main() {
  const options = parseOptions(process.argv.slice(2));
  // No .env loader or shared API service imports. Credentials exist only in the
  // explicitly launched worker environment, never in tests or log messages.
  const { url, key } = resolveConfig(process.env);
  const { createClient } = await import('@supabase/supabase-js');
  const client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(15000) }) },
  });
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  try {
    const { analyzeCaptureAfterExtraction } = await import('../app/api/lib/brain-cloud/auto-analysis.js');
    await runExtractWorker({ ...options, rpc: (name, args) => client.rpc(name, args), signal: controller.signal,
      afterPublish: job => analyzeCaptureAfterExtraction({ db: client, jobId: job.job_id, env: process.env }),
      log: summary => console.log(JSON.stringify(summary)) });
  } finally {
    process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(['EXTRACT_WORKER_DISABLED', 'EXTRACT_WORKER_CONFIG_REQUIRED', 'INVALID_WORKER_OPTIONS', 'INVALID_DOMAIN', 'INVALID_LANGUAGE'].includes(error?.message) ? error.message : 'EXTRACT_WORKER_STOPPED'); process.exitCode = 1; });
}

import { createWorkerPacing } from './worker-pacing.mjs';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { scoreAvailableArticleRevision } from '../app/api/lib/knowledge/article-quality/coverage.js';

const bounded = (value, fallback, max) => {
  const n = value ?? fallback;
  if (!Number.isInteger(n) || n < 1) throw new Error('INVALID_WORKER_OPTIONS');
  return Math.min(n, max);
};

const uuid = value => typeof value === 'string'
  && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

function validateClaims(jobs, size) {
  if (!Array.isArray(jobs) || jobs.length > size) throw new Error('INVALID_SCORE_CLAIM');
  const ids = new Set(); const tokens = new Set();
  for (const job of jobs) {
    if (!job || job.kind !== 'score' || job.score_recipe !== 'pa-article-quality-3' || !uuid(job.job_id) || !uuid(job.lease_token)) {
      throw new Error('INVALID_SCORE_CLAIM');
    }
    const id = job.job_id.toLowerCase(); const token = job.lease_token.toLowerCase();
    if (ids.has(id) || tokens.has(token)) throw new Error('INVALID_SCORE_CLAIM');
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
    throw new Error('SCORE_RPC_FAILED');
  }
}

async function processJob(rpc, job) {
  const fence = { p_job_id: job.job_id, p_lease_token: job.lease_token };
  let lost = false; let stopped = false; let heartbeat;
  // A serialized heartbeat avoids overlapping renewals; completion waits for
  // in-flight renewals. A synchronous scorer cannot rely on timers, so renew
  // again immediately before committing, with the DB enforcing actual expiry.
  const renew = async () => {
    try { await invoke(rpc, 'knowledge_coverage_job_renew', fence); }
    catch { lost = true; }
  };
  const timer = setInterval(() => {
    if (!stopped && !heartbeat) heartbeat = renew().finally(() => { heartbeat = undefined; });
  }, 15000);
  try {
    const revision = await invoke(rpc, 'knowledge_coverage_job_input', fence);
    if (lost) throw new Error('SCORE_LEASE_LOST');
    // Coverage scores exact available revision bytes through the pinned vendor adapter.
    const result = scoreAvailableArticleRevision(revision);
    stopped = true; clearInterval(timer);
    if (heartbeat) await heartbeat;
    if (lost) throw new Error('SCORE_LEASE_LOST');
    await renew();
    if (lost) throw new Error('SCORE_LEASE_LOST');
    await invoke(rpc, 'knowledge_coverage_job_complete', { ...fence, p_result: result });
    return true;
  } catch {
    stopped = true; clearInterval(timer);
    if (heartbeat) await heartbeat;
    // Failure itself is fenced; an expired worker cannot move a new lease.
    try { await invoke(rpc, 'knowledge_coverage_job_fail', { ...fence, p_error_code: 'SCORE_WORKER_FAILED' }); }
    catch { /* A subsequent claim will recover an expired lease. */ }
    return false;
  } finally {
    stopped = true; clearInterval(timer);
  }
}

export async function runCoverageBatch({ rpc, concurrency = 1, batchSize = 5, log = () => {} } = {}) {
  const width = bounded(concurrency, 2, 5);
  const size = Math.min(width, bounded(batchSize, 5, 5));
  const jobs = await invoke(rpc, 'knowledge_coverage_jobs_claim', { p_batch_size: size, p_lease_seconds: 60 });
  validateClaims(jobs, size); // Validate the entire batch before any input/write.
  let cursor = 0; let succeeded = 0;
  await Promise.all(Array.from({ length: Math.min(width, jobs.length) }, async () => {
    while (cursor < jobs.length) {
      const job = jobs[cursor++];
      if (await processJob(rpc, job)) succeeded++;
    }
  }));
  const summary = { claimed: jobs.length, succeeded, failed: jobs.length - succeeded };
  log(summary); // Aggregate counts only: no job IDs, tokens, bodies or RPC errors.
  return summary;
}

export async function reconcileCoverage({ rpc, userId, after = null, limit = 5 }) {
  if (!uuid(userId) || (after !== null && !uuid(after))) throw new Error('INVALID_WORKER_OPTIONS');
  const size = bounded(limit, 5, 5);
  const result = await invoke(rpc, 'knowledge_coverage_reconcile', { p_user: userId, p_after: after, p_limit: size });
  if (typeof result.enabled !== 'boolean' || ![result.scanned, result.enqueued, result.waiting_body].every(n => Number.isInteger(n) && n >= 0 && n <= size)
    || (result.next_cursor !== null && !uuid(result.next_cursor))) throw new Error('INVALID_COVERAGE_RECONCILE');
  return result;
}

const sleep = async (ms, signal) => {
  try { await delay(ms, undefined, { signal }); }
  catch (error) { if (error.name !== 'AbortError') throw error; }
};

export async function runCoverageWorker({ once = false, signal, sleep: pause = sleep, log = () => {}, ...options } = {}) {
  let cursor = null;
  const nextDelay = createWorkerPacing();
  while (!signal?.aborted) {
    let summary = null;
    try {
      if (options.userId) {
        const sweep = await reconcileCoverage({ rpc: options.rpc, userId: options.userId, after: cursor });
        cursor = sweep.next_cursor;
      }
      summary = await runCoverageBatch({ batchSize: 1, ...options, log });
    }
    catch {
      log({ error_code: 'SCORE_BATCH_FAILED' });
      if (once) throw new Error('SCORE_BATCH_FAILED');
    }
    if (once || signal?.aborted) break;
    await pause(nextDelay(summary), signal);
  }
}

export function parseOptions(args) {
  const options = { once: false, concurrency: 1 };
  for (const arg of args) {
    if (arg === '--once') options.once = true;
    else if (arg === '--continuous') options.once = false;
    else if (arg.startsWith('--user=')) {
      options.userId = arg.slice(7);
      if (!uuid(options.userId)) throw new Error('INVALID_WORKER_OPTIONS');
    }
    else if (/^--concurrency=\d+$/.test(arg)) options.concurrency = bounded(Number(arg.split('=')[1]), 2, 5);
    else throw new Error('INVALID_WORKER_OPTIONS');
  }
  return options;
}

async function main() {
  const options = parseOptions(process.argv.slice(2));
  // No .env loader or shared API service imports. Credentials exist only in the
  // explicitly launched worker environment, never in tests or log messages.
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('SCORE_WORKER_CONFIG_REQUIRED');
  const { createClient } = await import('@supabase/supabase-js');
  const client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(10000) }) },
  });
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  try {
    await runCoverageWorker({ ...options, rpc: (name, args) => client.rpc(name, args), signal: controller.signal,
      log: summary => console.log(JSON.stringify(summary)) });
  } finally {
    process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.error('SCORE_WORKER_STOPPED'); process.exitCode = 1; });
}

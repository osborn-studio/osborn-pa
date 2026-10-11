import { afterEach, describe, expect, it, vi } from 'vitest';
import { DOMAINS, applyProvenance, parseOptions, resolveConfig, runExtractBatch, runExtractWorker, validateResult } from '../scripts/knowledge-extract-worker.mjs';
import { EXTRACTOR_VERSION, ExtractionTransientError, hashText } from '../app/api/lib/knowledge/public-extractor.js';

const jobId = i => `aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, '0')}`;
const leaseToken = i => `bbbbbbbb-bbbb-4bbb-8bbb-${String(i).padStart(12, '0')}`;
const claimedJob = i => ({ job_id: jobId(i), lease_token: leaseToken(i), kind: 'extract' });
const input = { kind: 'extract', url: 'https://a-synthetic.com/post?private=SECRET_URL', channel: 'web', title: 't', identity_state: 'resolved', capture_epoch: 1, candidate: null, current: null };
const body = '研究证据与技术分析。'.repeat(100);
const complete = (overrides = {}) => ({ extractor_version: EXTRACTOR_VERSION, outcome: 'complete', reason_code: null, body_text: body, body_hash: hashText(body),
  format: 'markdown', language: 'zh-CN', domain: null, original_title: '原始研究', article_format: 'longform', source_metadata: { final_url: 'https://a-synthetic.com/post', http_status: 200 }, ...overrides });
function fakeRpc({ count = 1, reject = null, read = async () => input } = {}) {
  const calls = []; const results = []; const failures = [];
  const rpc = async (name, args) => {
    calls.push({ name, args });
    if (reject === name) return { data: null, error: { message: 'private body SECRET_ERROR' } };
    if (name === 'knowledge_extract_jobs_claim') return { data: Array.from({ length: Math.min(count, args.p_batch_size) }, (_, i) => claimedJob(i)), error: null };
    if (name === 'knowledge_extract_job_input') return { data: await read(), error: null };
    if (name === 'knowledge_extract_job_complete') results.push(args.p_result);
    if (name === 'knowledge_extract_job_fail') failures.push(args);
    return { data: true, error: null };
  };
  return { rpc, calls, results, failures };
}
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('extraction worker control flow', () => {
  it('publishes the extractor result through fenced RPCs only, with explicit operator domain', async () => {
    vi.stubGlobal('fetch', () => { throw new Error('network forbidden'); });
    const fake = fakeRpc(); const urls = [];
    const summary = await runExtractBatch({ rpc: fake.rpc, extract: async url => { urls.push(url); return complete(); }, domain: 'technology' });
    expect(summary).toEqual({ claimed: 1, complete: 1, partial: 0, blocked: 0, failed: 0, retried: 0 });
    expect(urls).toEqual([input.url]);
    expect(fake.results).toEqual([complete({ domain: 'technology' })]);
    expect(fake.calls.map(c => c.name)).toEqual(['knowledge_extract_jobs_claim', 'knowledge_extract_job_input', 'knowledge_extract_job_renew', 'knowledge_extract_job_complete']);
    for (const call of fake.calls.filter(c => c.name !== 'knowledge_extract_jobs_claim')) {
      expect(call.args.p_job_id).toBe(jobId(0)); expect(call.args.p_lease_token).toBe(leaseToken(0));
      expect(call.args).not.toHaveProperty('p_user_id'); expect(call.args).not.toHaveProperty('p_item_id'); expect(call.args).not.toHaveProperty('p_url');
    }
    expect(fake.calls[0].args).toEqual({ p_batch_size: 1, p_lease_seconds: 120 });
  });
  it('calls afterPublish only after a published body, counts queued analyses, and never lets it fail the job', async () => {
    const fake = fakeRpc({ count: 1 }); const seen = [];
    const summary = await runExtractBatch({ rpc: fake.rpc, extract: async () => complete(), afterPublish: async job => { seen.push(job.job_id); return { state: 'queued' }; } });
    expect(seen).toEqual([jobId(0)]);
    expect(summary).toMatchObject({ complete: 1, analysis_queued: 1 });
    const boom = await runExtractBatch({ rpc: fakeRpc().rpc, extract: async () => complete(), afterPublish: async () => { throw new Error('brain down'); } });
    expect(boom).toEqual({ claimed: 1, complete: 1, partial: 0, blocked: 0, failed: 0, retried: 0 });
    const blocked = vi.fn();
    await runExtractBatch({ rpc: fakeRpc().rpc, extract: async () => complete({ outcome: 'failed', reason_code: 'HTTP_ERROR', body_text: null, body_hash: null, article_format: null }), afterPublish: blocked }).catch(() => {});
    expect(blocked).not.toHaveBeenCalled();
  });
  it('leaves domain not_applicable (null) and page language untouched unless the operator sets them', async () => {
    const fake = fakeRpc();
    await runExtractBatch({ rpc: fake.rpc, extract: async () => complete({ language: 'en' }) });
    expect(fake.results[0]).toMatchObject({ domain: null, language: 'en' });
    const override = fakeRpc();
    await runExtractBatch({ rpc: override.rpc, extract: async () => complete({ language: null }), language: 'zh-Hans' });
    expect(override.results[0]).toMatchObject({ domain: null, language: 'zh-Hans' });
  });
  it('rejects invalid operator provenance before claiming anything', async () => {
    for (const options of [{ domain: 'everything' }, { domain: 'Finance' }, { language: 'zh_CN' }, { language: 'chinese' }]) {
      const fake = fakeRpc();
      await expect(runExtractBatch({ rpc: fake.rpc, extract: async () => complete(), ...options })).rejects.toThrow(/INVALID_(DOMAIN|LANGUAGE)/);
      expect(fake.calls).toEqual([]);
    }
    expect(() => applyProvenance(complete(), { domain: 'mindset' })).not.toThrow();
    expect(DOMAINS).toEqual(['finance', 'biopharma', 'technology', 'socio-political', 'linguistics', 'mindset']);
  });
  it('counts partial/blocked/failed outcomes as published, and transient errors as retried via the fenced fail RPC', async () => {
    const outcomes = ['partial', 'blocked', 'failed'];
    const fake = fakeRpc({ count: 3 }); let i = 0;
    const extract = async () => { const outcome = outcomes[i++]; return complete({ outcome, reason_code: 'synthetic_reason', body_text: outcome === 'partial' ? body : '', body_hash: hashText(outcome === 'partial' ? body : ''), article_format: undefined }); };
    expect(await runExtractBatch({ rpc: fake.rpc, extract, concurrency: 3 })).toEqual({ claimed: 3, complete: 0, partial: 1, blocked: 1, failed: 1, retried: 0 });
    const transient = fakeRpc();
    expect(await runExtractBatch({ rpc: transient.rpc, extract: async () => { throw new ExtractionTransientError('http_503'); } })).toMatchObject({ retried: 1 });
    expect(transient.failures).toEqual([{ p_job_id: jobId(0), p_lease_token: leaseToken(0), p_error_code: 'EXTRACT_FETCH_FAILED' }]);
    expect(transient.results).toEqual([]);
    const crash = fakeRpc();
    await runExtractBatch({ rpc: crash.rpc, extract: async () => { throw new Error('parser exploded with SECRET_BODY'); } });
    expect(crash.failures[0].p_error_code).toBe('EXTRACT_WORKER_FAILED');
  });
  it('refuses to publish a result that violates the pinned contract', async () => {
    const bad = [
      complete({ extractor_version: 'other-v9' }), complete({ outcome: 'complete', reason_code: 'x' }), complete({ outcome: 'partial', reason_code: null }),
      complete({ outcome: 'partial', reason_code: 'r' }), complete({ body_hash: 'nope' }), complete({ format: 'html' }),
      complete({ article_format: 'epic' }), complete({ source_metadata: [] }), complete({ language: 'zh_CN' }), 'text', null,
    ];
    for (const result of bad) {
      const fake = fakeRpc();
      await runExtractBatch({ rpc: fake.rpc, extract: async () => result });
      expect(fake.results).toEqual([]); expect(fake.failures[0].p_error_code).toBe('EXTRACT_WORKER_FAILED');
    }
    expect(() => validateResult(complete())).not.toThrow();
    // The extractor never sets a domain; an operator domain is applied afterwards and must be one of the six.
    expect(applyProvenance(complete({ domain: 'finance' }), {})).toMatchObject({ domain: null });
  });
  it('fails a job whose input is not an extract target without invoking the extractor', async () => {
    for (const read of [async () => ({ kind: 'score', url: 'https://a-synthetic.com' }), async () => ({ kind: 'extract', url: null }), async () => null]) {
      const fake = fakeRpc({ read }); let invoked = false;
      await runExtractBatch({ rpc: fake.rpc, extract: async () => { invoked = true; return complete(); } });
      expect(invoked).toBe(false); expect(fake.failures).toHaveLength(1);
    }
  });
  it.each([
    ['not an array', {}], ['null row', [null]], ['wrong kind', [{ ...claimedJob(0), kind: 'score' }]], ['missing kind', [{ job_id: jobId(0), lease_token: leaseToken(0) }]],
    ['malformed job', [{ ...claimedJob(0), job_id: 'job-0' }]], ['malformed token', [{ ...claimedJob(0), lease_token: 42 }]],
    ['duplicate job', [claimedJob(0), { ...claimedJob(1), job_id: jobId(0).toUpperCase() }]], ['duplicate token', [claimedJob(0), { ...claimedJob(1), lease_token: leaseToken(0) }]],
    ['oversized batch', Array.from({ length: 6 }, (_, i) => claimedJob(i))],
  ])('rejects claim batch with %s before any input read', async (_, claims) => {
    const processed = [];
    const rpc = async (name, args) => { if (name === 'knowledge_extract_jobs_claim') return { data: claims }; processed.push({ name, args }); return { data: input }; };
    await expect(runExtractBatch({ rpc, extract: async () => complete() })).rejects.toThrow('INVALID_EXTRACT_CLAIM');
    expect(processed).toEqual([]);
  });
  it.each(['knowledge_extract_job_input', 'knowledge_extract_job_renew', 'knowledge_extract_job_complete'])('never logs URLs, bodies or RPC errors when %s fails', async reject => {
    const fake = fakeRpc({ reject }); const logs = [];
    expect(await runExtractBatch({ rpc: fake.rpc, extract: async () => complete(), log: event => logs.push(event) })).toMatchObject({ complete: 0, retried: 1 });
    expect(fake.failures).toHaveLength(1);
    expect(JSON.stringify([fake.failures, logs])).not.toMatch(/SECRET|a\.example|研究证据|原始研究/);
    if (reject !== 'knowledge_extract_job_complete') expect(fake.results).toHaveLength(0);
  });
  it('bounds concurrency to at most three simultaneous extractions', async () => {
    let active = 0; let peak = 0;
    const fake = fakeRpc({ count: 5 });
    const extract = async () => { active++; peak = Math.max(peak, active); await new Promise(resolve => setTimeout(resolve, 5)); active--; return complete(); };
    expect(await runExtractBatch({ rpc: fake.rpc, extract, concurrency: 99, batchSize: 500 })).toMatchObject({ complete: 3 });
    expect(peak).toBe(3); expect(fake.calls[0].args).toEqual({ p_batch_size: 3, p_lease_seconds: 120 });
  });
  it('renews the lease during slow fetches and never publishes after lease loss', async () => {
    vi.useFakeTimers();
    const fake = fakeRpc({ reject: 'knowledge_extract_job_renew' });
    const work = runExtractBatch({ rpc: fake.rpc, extract: async () => { await new Promise(resolve => setTimeout(resolve, 40000)); return complete(); } });
    await vi.advanceTimersByTimeAsync(41000); await work;
    expect(fake.results).toHaveLength(0); expect(fake.calls.filter(c => c.name === 'knowledge_extract_job_renew').length).toBeGreaterThanOrEqual(1);
    const healthy = fakeRpc();
    const slow = runExtractBatch({ rpc: healthy.rpc, extract: async () => { await new Promise(resolve => setTimeout(resolve, 70000)); return complete(); } });
    await vi.advanceTimersByTimeAsync(71000); await slow;
    expect(healthy.calls.filter(c => c.name === 'knowledge_extract_job_renew').length).toBeGreaterThanOrEqual(3);
    expect(healthy.results).toHaveLength(1);
  });
  it('once claims one batch; continuous mode stops on abort; claim failure is surfaced without payloads', async () => {
    const once = fakeRpc({ count: 0 }); await runExtractWorker({ rpc: once.rpc, extract: async () => complete(), once: true });
    expect(once.calls).toHaveLength(1);
    const controller = new AbortController(); const continuous = fakeRpc({ count: 0 });
    await runExtractWorker({ rpc: continuous.rpc, extract: async () => complete(), signal: controller.signal, sleep: async () => controller.abort() });
    expect(continuous.calls).toHaveLength(1);
    const broken = fakeRpc({ reject: 'knowledge_extract_jobs_claim' }); const logs = [];
    await expect(runExtractWorker({ rpc: broken.rpc, once: true, log: e => logs.push(e) })).rejects.toThrow('EXTRACT_BATCH_FAILED');
    expect(logs).toEqual([{ error_code: 'EXTRACT_BATCH_FAILED' }]);
  });
  it('paces successful work and repeated RPC failures using actual batch results', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      for (const reject of [null, 'knowledge_extract_jobs_claim']) {
        const controller = new AbortController(); const waits = [];
        const fake = fakeRpc({ reject });
        await runExtractWorker({ rpc: fake.rpc, signal: controller.signal,
          extract: async () => complete(),
          sleep: async ms => { waits.push(ms); if (waits.length === 2) controller.abort(); } });
        expect(waits).toEqual(reject ? [10000, 20000] : [5000, 5000]);
        expect(fake.calls[0].args.p_batch_size).toBe(1);
      }
    } finally { vi.restoreAllMocks(); }
  });
  it('validates CLI flags, caps concurrency/batch and requires an explicit launch gate', () => {
    expect(parseOptions(['--once', '--concurrency=99', '--batch=50', '--domain=finance', '--language=zh-CN'])).toEqual({ once: true, concurrency: 3, batchSize: 5, domain: 'finance', language: 'zh-CN' });
    expect(parseOptions([])).toEqual({ once: false, concurrency: 1, batchSize: 1, domain: null, language: null });
    expect(() => parseOptions(['--domain=all'])).toThrow('INVALID_DOMAIN'); expect(() => parseOptions(['--language=zh_CN'])).toThrow('INVALID_LANGUAGE');
    expect(() => parseOptions(['--concurrency=0'])).toThrow(); expect(() => parseOptions(['--score'])).toThrow('INVALID_WORKER_OPTIONS');
    expect(() => resolveConfig({})).toThrow('EXTRACT_WORKER_DISABLED');
    expect(() => resolveConfig({ KNOWLEDGE_EXTRACT_WORKER: 'on', SUPABASE_URL: 'u', SUPABASE_SERVICE_ROLE_KEY: 'k' })).toThrow('EXTRACT_WORKER_DISABLED');
    expect(() => resolveConfig({ KNOWLEDGE_EXTRACT_WORKER: 'public-web' })).toThrow('EXTRACT_WORKER_CONFIG_REQUIRED');
    expect(resolveConfig({ KNOWLEDGE_EXTRACT_WORKER: 'public-web', SUPABASE_URL: 'u', SUPABASE_SERVICE_ROLE_KEY: 'k' })).toEqual({ url: 'u', key: 'k' });
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { runCoverageBatch, runCoverageWorker, parseOptions, reconcileCoverage } from '../scripts/knowledge-coverage-worker.mjs';
import { scoreAvailableArticleRevision } from '../app/api/lib/knowledge/article-quality/coverage.js';

const revision = {
  id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', body_text: '研究证据与技术分析。'.repeat(100),
  extraction_state: 'complete', domain: 'technology', language: 'zh', format: 'markdown',
  source_metadata: { content_kind: 'original', article_format: 'longform', original_title: '原始研究' },
  title_norm: 'mutable title must never be used',
};
const jobId = i => `aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, '0')}`;
const leaseToken = i => `bbbbbbbb-bbbb-4bbb-8bbb-${String(i).padStart(12, '0')}`;
const claimedJob = i => ({ job_id: jobId(i), lease_token: leaseToken(i), kind: 'score', score_recipe: 'pa-article-quality-3' });
function fakeRpc({ count = 1, reject = null, read = async () => revision } = {}) {
  const calls = []; const scores = []; const failures = [];
  const rpc = async (name, args) => {
    calls.push({ name, args });
    if (reject === name) return { data: null, error: { message: 'private body SECRET token' } };
    if (name === 'knowledge_coverage_jobs_claim') return { data: Array.from({ length: Math.min(count, args.p_batch_size) }, (_, i) => claimedJob(i)), error: null };
    if (name === 'knowledge_coverage_job_input') return { data: await read(), error: null };
    if (name === 'knowledge_coverage_job_complete') scores.push(args.p_result);
    if (name === 'knowledge_coverage_job_fail') failures.push(args);
    return { data: true, error: null };
  };
  return { rpc, calls, scores, failures };
}
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
describe('score-only worker control flow', () => {
  it('scores the original revision/title with the pinned scorer and writes only fenced RPCs', async () => {
    vi.stubGlobal('fetch', () => { throw new Error('network forbidden'); });
    const fake = fakeRpc();
    expect(await runCoverageBatch({ rpc: fake.rpc })).toEqual({ claimed: 1, succeeded: 1, failed: 0 });
    expect(fake.scores).toEqual([scoreAvailableArticleRevision(revision)]);
    for (const call of fake.calls.filter(c => c.name !== 'knowledge_coverage_jobs_claim')) {
      expect(call.args.p_job_id).toBe(jobId(0)); expect(call.args.p_lease_token).toBe(leaseToken(0));
      expect(call.args).not.toHaveProperty('p_user_id'); expect(call.args).not.toHaveProperty('p_revision_id');
      expect(call.args).not.toHaveProperty('p_item_id');
    }
  });
  it.each(['en', 'ja', null])('scores partial unverified available text in %s', async language => {
    const row = { ...revision, language, extraction_state: 'partial', source_metadata: {} };
    const fake = fakeRpc({ read: async () => row });
    await runCoverageBatch({ rpc: fake.rpc });
    expect(fake.scores).toEqual([scoreAvailableArticleRevision(row)]);
    expect(fake.scores[0]).toMatchObject({ scoring_state: 'complete', quality_basis: 'available_text' });
  });
  it('persists waiting_body with null and rejects malformed provenance without coercion', async () => {
    for (const patch of [{ body_text: '' }, { source_metadata: { original_title: 42 } }]) {
      const row = { ...revision, ...patch }; const fake = fakeRpc({ read: async () => row });
      await runCoverageBatch({ rpc: fake.rpc });
      expect(fake.scores).toEqual([scoreAvailableArticleRevision(row)]);
      expect(fake.scores[0].score).toBeNull();
    }
  });
  it.each([
    ['not an array', {}], ['v2 claim', [{ ...claimedJob(0), score_recipe: 'pa-article-quality-2' }]], ['null row', [null]],
    ['missing kind', [{ job_id: jobId(0), lease_token: leaseToken(0) }]],
    ['wrong kind', [{ ...claimedJob(0), kind: 'extract' }]],
    ['empty kind', [{ ...claimedJob(0), kind: '' }]],
    ['non-string job', [{ ...claimedJob(0), job_id: 42 }]],
    ['malformed job', [{ ...claimedJob(0), job_id: 'job-0' }]],
    ['non-string token', [{ ...claimedJob(0), lease_token: {} }]],
    ['malformed token', [{ ...claimedJob(0), lease_token: 'lease-0' }]],
    ['duplicate job', [claimedJob(0), { ...claimedJob(1), job_id: jobId(0) }]],
    ['duplicate token', [claimedJob(0), { ...claimedJob(1), lease_token: leaseToken(0) }]],
    ['duplicate UUID case', [claimedJob(0), { ...claimedJob(1), job_id: jobId(0).toUpperCase() }]],
    ['oversized batch', Array.from({ length: 6 }, (_, i) => claimedJob(i))],
  ])('rejects %s before processing any row', async (_, claims) => {
    const processed = [];
    const rpc = async (name, args) => {
      if (name === 'knowledge_coverage_jobs_claim') return { data: claims };
      processed.push({ name, args }); return { data: revision };
    };
    await expect(runCoverageBatch({ rpc })).rejects.toThrow('INVALID_SCORE_CLAIM');
    expect(processed).toEqual([]);
  });
  it.each(['knowledge_coverage_job_input', 'knowledge_coverage_job_renew', 'knowledge_coverage_job_complete'])('never logs RPC errors or bodies when %s fails', async reject => {
    const fake = fakeRpc({ reject }); const logs = [];
    expect(await runCoverageBatch({ rpc: fake.rpc, log: event => logs.push(event) })).toMatchObject({ succeeded: 0, failed: 1 });
    expect(fake.failures).toHaveLength(1);
    expect(JSON.stringify([fake.failures, logs])).not.toMatch(/private body|SECRET|原始研究/);
    if (reject !== 'knowledge_coverage_job_complete') expect(fake.scores).toHaveLength(0);
  });
  it('bounds claims and simultaneous input processing to configured concurrency', async () => {
    let active = 0; let peak = 0;
    const fake = fakeRpc({ count: 5, read: async () => {
      active++; peak = Math.max(peak, active);
      await new Promise(resolve => setTimeout(resolve, 5)); active--; return revision;
    } });
    expect(await runCoverageBatch({ rpc: fake.rpc, concurrency: 2, batchSize: 500 })).toMatchObject({ succeeded: 2 });
    expect(peak).toBe(2);
    expect(fake.calls[0].args).toEqual({ p_batch_size: 2, p_lease_seconds: 60 });
  });
  it('renews during slow RPC work and stops after lease loss', async () => {
    vi.useFakeTimers();
    const fake = fakeRpc({ reject: 'knowledge_coverage_job_renew', read: async () => {
      await new Promise(resolve => setTimeout(resolve, 20000)); return revision;
    } });
    const work = runCoverageBatch({ rpc: fake.rpc });
    await vi.advanceTimersByTimeAsync(21000); await work;
    expect(fake.scores).toHaveLength(0);
  });
  it('once claims one batch and continuous mode stops on abort without leaking timers', async () => {
    const once = fakeRpc({ count: 0 }); await runCoverageWorker({ rpc: once.rpc, once: true });
    expect(once.calls).toHaveLength(1);
    const controller = new AbortController(); const continuous = fakeRpc({ count: 0 });
    await runCoverageWorker({ rpc: continuous.rpc, signal: controller.signal, sleep: async () => controller.abort() });
    expect(continuous.calls).toHaveLength(1);
  });
  it('surfaces claim failure without exposing error payloads', async () => {
    const fake = fakeRpc({ reject: 'knowledge_coverage_jobs_claim' });
    await expect(runCoverageBatch({ rpc: fake.rpc })).rejects.toThrow('SCORE_RPC_FAILED');
  });
  it('requires an explicit valid owner for bounded reconciliation', async () => {
    const rpc = vi.fn(async () => ({ data: { enabled: true, scanned: 5, enqueued: 3, waiting_body: 1, next_cursor: jobId(5) } }));
    expect(await reconcileCoverage({ rpc, userId: jobId(1), limit: 100 })).toMatchObject({ enqueued: 3 });
    expect(rpc.mock.calls[0][1]).toEqual({ p_user: jobId(1), p_after: null, p_limit: 5 });
    await expect(reconcileCoverage({ rpc, userId: null })).rejects.toThrow('INVALID_WORKER_OPTIONS');
    await expect(reconcileCoverage({ rpc: async () => ({ data: { scanned: 999 } }), userId: jobId(1) })).rejects.toThrow('INVALID_COVERAGE_RECONCILE');
  });
  it('continuous owner sweep advances a bounded cursor and wraps after the end', async () => {
    const controller = new AbortController(); const cursors = []; let cycles = 0;
    const rpc = async (name, args) => {
      if (name === 'knowledge_coverage_jobs_claim') return { data: [] };
      cursors.push(args.p_after);
      return { data: { enabled: true, scanned: cursors.length === 2 ? 0 : 1, enqueued: 0, waiting_body: 0, next_cursor: cursors.length === 2 ? null : jobId(5) } };
    };
    await runCoverageWorker({ rpc, userId: jobId(1), signal: controller.signal, sleep: async () => { if (++cycles === 3) controller.abort(); } });
    expect(cursors).toEqual([null, jobId(5), null]);
    expect(parseOptions(['--once', '--user=' + jobId(1)])).toMatchObject({ userId: jobId(1) });
    expect(() => parseOptions(['--user=all'])).toThrow('INVALID_WORKER_OPTIONS');
  });
  it('paces successful work and repeated RPC failures using actual batch results', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      for (const reject of [null, 'knowledge_coverage_jobs_claim']) {
        const controller = new AbortController(); const waits = [];
        const fake = fakeRpc({ reject });
        await runCoverageWorker({ rpc: fake.rpc, signal: controller.signal,

          sleep: async ms => { waits.push(ms); if (waits.length === 2) controller.abort(); } });
        expect(waits).toEqual(reject ? [10000, 20000] : [5000, 5000]);
        expect(fake.calls[0].args.p_batch_size).toBe(1);
      }
    } finally { vi.restoreAllMocks(); }
  });
  it('validates CLI flags and caps concurrency', () => {
    expect(parseOptions(['--once', '--concurrency=99'])).toMatchObject({ once: true, concurrency: 5 });
    expect(parseOptions([])).toMatchObject({ once: false, concurrency: 1 });
    expect(() => parseOptions(['--concurrency=0'])).toThrow();
    expect(() => parseOptions(['--extract'])).toThrow();
  });
});

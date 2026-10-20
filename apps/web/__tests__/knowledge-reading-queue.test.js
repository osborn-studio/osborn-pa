import { describe, it, expect, vi, afterEach } from 'vitest';
import { hashBody, scoreArticleRevision, isCurrentValidScore, isCurrentValidScoreMetadata, SCORING_IDENTITY } from '../app/api/lib/knowledge/article-quality/index.js';
import { createReadingQueueHandler } from '../app/api/lib/knowledge/reading-queue-api.js';
import { createReadPolicyHandler } from '../app/api/lib/knowledge/read-policy-api.js';
import { GET as queueGET } from '../app/api/knowledge/reading-queue/route.js';
import { GET as policyGET, PUT as policyPUT } from '../app/api/knowledge/read-policy/route.js';
const user = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const other = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const event = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const defaults = { version: 1, rule_min: 80, value_min: 75, allow_personal_override: false };
const id = n => `cccccccc-cccc-4ccc-8ccc-${String(n).padStart(12, '0')}`;
function fixture(n = 1, score = 80, value) {
  const full = { id: id(n + 100), body_text: '技术研究与实验证据。'.repeat(100), extraction_state: 'complete',
    language: 'zh', domain: 'technology', format: 'markdown',
    source_metadata: { content_kind: 'original', article_format: 'longform', original_title: '原始标题' } };
  const snapshot = { ...scoreArticleRevision(full), score, level: score >= 80 ? 'S' : score >= 60 ? 'A' : score >= 40 ? 'B' : 'C' };
  const { body_text, ...metadata } = full;
  return { full, entry: { item: { id: id(n), canonical_id: id(n), title_norm: 'Title', url_norm: 'https://example.com', channel: 'web',
    first_seen_at: '2026-09-13T12:00:00.123456+00:00', current_revision_id: full.id, removed_at: null },
  revision: { ...metadata, body_hash: hashBody(body_text), has_original_body: true }, score: snapshot,
  reader: null, values: value === undefined ? [] : [{ phase: 'after_read', value }] } };
}
const get = (query = '') => new Request(`https://pa.example/api/knowledge/reading-queue${query}`);
const payload = () => ({ activate: true, event_uuid: event, expected_version: 1, rule_min: 80, value_min: 75, allow_personal_override: false });
const put = (body = payload(), origin = 'https://pa.example') => new Request('https://pa.example/api/knowledge/read-policy', {
  method: 'PUT', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(body),
});
function setup(rows = [], policy = defaults, overrides = {}) {
  const rpc = vi.fn(async name => ({ data: name === 'knowledge_read_candidates' ? rows : policy }));
  const deps = { enabled: () => true, resolveUser: async () => ({ userId: user, source: 'session' }), getDatabase: () => ({ rpc }), ...overrides };
  return { rpc, queue: createReadingQueueHandler(deps), read: createReadPolicyHandler('GET', deps), write: createReadPolicyHandler('PUT', deps) };
}
afterEach(() => vi.unstubAllEnvs());
describe('strict metadata score validation', () => {
  it('agrees with full-body validation across supported revisions and string-only frozen titles', () => {
    for (const title of ['原始标题', '', undefined, null, 42, true, {}, ['早报']]) {
      for (const language of ['zh', 'zh-CN', 'zh-Hans', 'zh-Hans-CN']) {
        const { full } = fixture(); full.language = language; full.source_metadata.original_title = title;
        const score = scoreArticleRevision(full);
        const { body_text, ...metadata } = full;
        expect(isCurrentValidScore(score, full)).toBe(true);
        expect(isCurrentValidScoreMetadata(score, { ...metadata, body_hash: hashBody(body_text), has_original_body: true })).toBe(true);
      }
    }
  });
  it('full-body validation computes actual UTF8 hash even if stored metadata claims otherwise', () => {
    const { full, entry } = fixture();
    expect(isCurrentValidScore(entry.score, { ...full, body_text: 'forged', body_hash: entry.score.body_hash })).toBe(false);
    expect(isCurrentValidScoreMetadata(entry.score, { ...entry.revision, body_hash: 'f'.repeat(64) })).toBe(false);
  });
  it('agrees on every supported domain/format and rejects incomplete or whitespace-only originals', () => {
    for (const domain of ['finance', 'biopharma', 'technology', 'socio-political', 'linguistics', 'mindset']) {
      for (const format of ['text', 'markdown']) {
        const { full } = fixture(); Object.assign(full, { domain, format });
        const score = scoreArticleRevision(full);
        const { body_text, ...metadata } = full;
        expect(isCurrentValidScore(score, full)).toBe(true);
        expect(isCurrentValidScoreMetadata(score, { ...metadata, body_hash: hashBody(body_text), has_original_body: true })).toBe(true);
      }
    }
    for (const patch of [{ body_text: '\uFEFF\u2000 \n' }, { extraction_state: 'partial' }, { language: 'en' }, { format: 'transcript' }]) {
      const full = { ...fixture().full, ...patch }; const score = scoreArticleRevision(full);
      const { body_text, ...metadata } = full;
      expect(isCurrentValidScore(score, full)).toBe(false);
      expect(isCurrentValidScoreMetadata(score, { ...metadata, body_hash: hashBody(body_text), has_original_body: Boolean(body_text.trim()) })).toBe(false);
    }
  });
  it.each([null, undefined, '', 'x'.repeat(64), 'a'.repeat(63), 'a'.repeat(65), 42])('rejects absent/malformed body_hash %s even when score agrees', body_hash => {
    const { entry } = fixture();
    expect(isCurrentValidScoreMetadata({ ...entry.score, body_hash }, { ...entry.revision, body_hash })).toBe(false);
  });
  it('rejects every changed pin, score shape, revision hash and applicability field', () => {
    const { full, entry } = fixture();
    for (const patch of [
      ...Object.keys(SCORING_IDENTITY).map(key => ({ [key]: 'forged' })),
      { revision_id: id(900) }, { title_hash: hashBody('mutable title') }, { body_hash: 'f'.repeat(64) },
      { domain: 'finance' }, { language: 'en' }, { format: 'html' }, { scoring_state: 'pending' },
      { applicability: 'not_applicable' }, { score: '80' }, { score: -1 }, { score: 111 }, { score: 80.5 }, { max_score: 100 }, { level: 'A' },
    ]) {
      expect(isCurrentValidScoreMetadata({ ...entry.score, ...patch }, entry.revision)).toBe(false);
      expect(isCurrentValidScore({ ...entry.score, ...patch }, full)).toBe(false);
    }
    for (const patch of [{ has_original_body: false }, { has_original_body: 'true' }, { has_original_body: undefined },
      { extraction_state: 'partial' }, { language: 'en' }, { domain: null }, { domain: 'unknown' }, { format: 'html' },
      { source_metadata: {} }, { source_metadata: { ...entry.revision.source_metadata, content_kind: 'summary' } },
      { source_metadata: { ...entry.revision.source_metadata, article_format: 'short' } },
      { source_metadata: { ...entry.revision.source_metadata, original_title: 'edited' } }]) {
      expect(isCurrentValidScoreMetadata(entry.score, { ...entry.revision, ...patch })).toBe(false);
    }
  });
});
describe('owner reading queue API', () => {
  it('the off switch closes all routes; anonymous reads fail and responses are private', async () => {
    // Unset/empty now means "the knowledge_reader grant decides" (design §3.1); 'off' is the kill switch.
    vi.stubEnv('KNOWLEDGE_READER_V2', 'off');
    for (const handler of [queueGET, policyGET, policyPUT]) expect((await handler(get())).status).toBe(404);
    const { queue, rpc } = setup([], defaults, { resolveUser: async () => ({ userId: null }) });
    expect((await queue(get())).status).toBe(401); expect(rpc).not.toHaveBeenCalled();
    expect((await setup().queue(get())).headers.get('cache-control')).toBe('private, no-store');
  });
  it('applies 80/75, preserves zero and absence, ignores expectation/progress, excludes explicit completion', async () => {
    const rows = [fixture(1, 80).entry, fixture(2, 79).entry, fixture(3, 80, 0).entry,
      fixture(4, 80, 74).entry, fixture(5, 80, 75).entry, fixture(6, 110, 100).entry,
      fixture(7, 80).entry, fixture(8, 80).entry];
    rows[5].reader = { completed_at: '2026-09-13T12:01:00Z' };
    rows[6].values = [{ phase: 'expectation', value: 0 }];
    rows[6].reader = { opened_at: 'now', progress_anchor: { percent: 100 }, completed_at: null };
    rows[7].item.current_revision_id = id(999);
    const { queue, rpc } = setup(rows); const result = await (await queue(get())).json();
    expect(result.automatic.map(e => e.item.id)).toEqual([id(1), id(5), id(7)]);
    expect(result.priority).toEqual([]); expect(result.scanned_count).toBe(8);
    expect(result.has_more).toBe(false); expect(result.next_cursor).toBeNull();
    expect(rpc.mock.calls.find(([name]) => name === 'knowledge_read_candidates')[1]).toMatchObject({ p_user: user, p_identity: SCORING_IDENTITY, p_limit: 51 });
    expect(result.automatic[0].inclusion_reason).toBe('thresholds_met');
  });
  it('personal override is explicit true, separate priority, and still requires a valid score', async () => {
    const rows = [fixture(1, 79, 75).entry, fixture(2, 80, 75).entry, fixture(3, 79, 75).entry];
    rows[2].score = null;
    const result = await (await setup(rows, { ...defaults, allow_personal_override: true }).queue(get())).json();
    expect(result.automatic.map(e => e.item.id)).toEqual([id(2)]);
    expect(result.priority.map(e => e.item.id)).toEqual([id(1)]);
    expect(result.priority[0].inclusion_reason).toBe('personal_override');
    expect((await (await setup(rows, { ...defaults, allow_personal_override: 'true' }).queue(get())).json()).priority).toEqual([]);
  });
  it.each(['?scope=discovery', '?scope=', '?limit=0', '?limit=51', '?limit=1.2', '?limit=1e1', '?limit=', '?explicit_priority=true', '?allow_personal_override=true', '?scope=collection&scope=discovery'])('rejects unsupported query %s', async query => {
    const { queue } = setup(); expect((await queue(get(query))).status).toBe(400);
  });
  it('never exposes bodies, snapshots, candidate exclusions, or accepts candidate explicit priority', async () => {
    const row = fixture(1, 79).entry;
    row.explicit_priority = true; row.revision.body_text = 'PRIVATE BODY'; row.legacy_body = 'PRIVATE LEGACY';
    const result = await (await setup([row]).queue(get())).json();
    expect(result.automatic).toEqual([]); expect(result.priority).toEqual([]); expect(result.excluded).toBeUndefined();
    const good = fixture(2).entry; good.revision.body_text = 'PRIVATE BODY'; good.score.details = { private: 'PRIVATE SCORE' };
    const text = JSON.stringify(await (await setup([good]).queue(get())).json());
    for (const forbidden of ['PRIVATE', 'body_text', 'legacy_body', 'result_snapshot', 'details', 'excluded']) expect(text).not.toContain(forbidden);
  });
  it('scans no more than 50; empty automatic can have a cursor and does not relax policy', async () => {
    const rows = Array.from({ length: 51 }, (_, i) => fixture(i + 1, 79).entry);
    const { queue } = setup(rows); const result = await (await queue(get())).json();
    expect(result.automatic).toEqual([]); expect(result.scanned_count).toBe(50); expect(result.has_more).toBe(true);
    expect(result.next_cursor).toEqual(expect.any(String)); expect(result.policy).toEqual(defaults);
    const { queue: next, rpc } = setup([fixture(51).entry]);
    const page = await (await next(get(`?cursor=${result.next_cursor}`))).json();
    expect(page.has_more).toBe(false); expect(page.automatic).toHaveLength(1);
    expect(rpc.mock.calls.find(([name]) => name === 'knowledge_read_candidates')[1]).toMatchObject({ p_after_id: id(50), p_after_time: '2026-09-13T12:00:00.123456Z' });
  });
  it('limit bounds included items across buckets, and cursor resumes after last scanned candidate', async () => {
    const rows = [fixture(1, 79).entry, fixture(2, 79, 75).entry, fixture(3).entry];
    const result = await (await setup(rows, { ...defaults, allow_personal_override: true }).queue(get('?limit=1'))).json();
    expect(result.priority).toHaveLength(1); expect(result.automatic).toEqual([]); expect(result.scanned_count).toBe(2);
    expect(JSON.parse(Buffer.from(result.next_cursor, 'base64url'))).toMatchObject({ id: id(2), policy_version: 1, user, scope: 'collection', version: 1 });
  });
  it('rejects stale, foreign, malformed, wrong-scope and old-policy cursors', async () => {
    const first = await (await setup(Array.from({ length: 51 }, (_, i) => fixture(i + 1).entry)).queue(get('?limit=1'))).json();
    const anchor = JSON.parse(Buffer.from(first.next_cursor, 'base64url'));
    for (const patch of [{ identity_hash: 'previous-engine' }, { user: other }, { scope: 'discovery' }, { version: 2 }, { policy_version: 2 }, { expires: 0 }, { id: 'bad' }, { time: '2026-02-30T00:00:00Z' }]) {
      const cursor = Buffer.from(JSON.stringify({ ...anchor, ...patch })).toString('base64url');
      const response = await setup().queue(get(`?cursor=${cursor}`));
      expect(response.status).toBe(400); expect((await response.json()).error.code).toBe('CURSOR_EXPIRED');
    }
    expect((await (await setup([], { ...defaults, version: 2 }).queue(get(`?cursor=${first.next_cursor}`))).json()).error.code).toBe('CURSOR_EXPIRED');
  });
  it('fails closed on database errors without returning candidate internals', async () => {
    for (const name of ['knowledge_read_policy_current', 'knowledge_read_candidates']) {
      const { queue, rpc } = setup();
      rpc.mockImplementation(async called => called === name ? { error: { message: 'PRIVATE SQL' } } : { data: defaults });
      const response = await queue(get()); expect(response.status).toBe(503);
      expect(JSON.stringify(await response.json())).not.toContain('PRIVATE');
    }
  });
});
describe('versioned read policy API', () => {
  it('returns current policy without mutating and sends authenticated activation to RPC', async () => {
    const { read, write, rpc } = setup();
    expect(await (await read(get())).json()).toEqual(defaults);
    const response = await write(put()); expect(response.status).toBe(200);
    expect(rpc.mock.calls.at(-1)).toEqual(['knowledge_read_policy_activate', { p_user: user, p_event: event, p_expected_version: 1,
      p_payload: { activate: true, rule_min: 80, value_min: 75, allow_personal_override: false } }]);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
  });
  it.each([{ activate: false }, { activate: undefined }, { event_uuid: 'bad' }, { expected_version: 0 }, { expected_version: 1.2 },
    { rule_min: -1 }, { rule_min: 111 }, { rule_min: '80' }, { rule_min: 80.2 }, { value_min: null }, { value_min: 101 },
    { allow_personal_override: 'true' }, { allow_personal_override: undefined }, { explicit_priority: true }, { user_id: other }])('rejects invalid activation %j', async patch => {
    const { write, rpc } = setup(); expect((await write(put({ ...payload(), ...patch }))).status).toBe(400); expect(rpc).not.toHaveBeenCalled();
  });
  it('allows threshold endpoints, requires same origin for sessions and bounds body', async () => {
    for (const [rule_min, value_min] of [[0, 0], [110, 100]]) expect((await setup().write(put({ ...payload(), rule_min, value_min }))).status).toBe(200);
    const { write, rpc } = setup(); expect((await write(put(payload(), 'https://evil.example'))).status).toBe(403); expect(rpc).not.toHaveBeenCalled();
    expect((await write(put({ ...payload(), padding: 'x'.repeat(17000) }))).status).toBe(413);
  });
  it('rejects anonymous policy reads/writes, missing origin, malformed JSON and non-JSON', async () => {
    const anonymous = setup([], defaults, { resolveUser: async () => ({ userId: null }) });
    expect((await anonymous.read(get())).status).toBe(401); expect((await anonymous.write(put())).status).toBe(401);
    expect(anonymous.rpc).not.toHaveBeenCalled();
    const { write } = setup(); const missing = put(); missing.headers.delete('origin');
    expect((await write(missing)).status).toBe(403);
    for (const body of [null, [], 'string']) expect((await write(put(body))).status).toBe(400);
    const malformed = new Request('https://pa.example/api/knowledge/read-policy', { method: 'PUT',
      headers: { origin: 'https://pa.example', 'content-type': 'application/json' }, body: '{bad' });
    expect((await write(malformed)).status).toBe(400);
    const nonJson = put(); nonJson.headers.set('content-type', 'text/plain');
    expect((await write(nonJson)).status).toBe(400);
  });
  it('maps conflicts safely and does not expose DB messages', async () => {
    const { write, rpc } = setup();
    for (const message of ['VERSION_CONFLICT', 'IDEMPOTENCY_CONFLICT']) {
      rpc.mockResolvedValue({ error: { message, details: '{"current_version":3}' } });
      const response = await write(put()); expect(response.status).toBe(409); expect((await response.json()).error).toMatchObject({ code: message, current_version: 3 });
    }
    rpc.mockResolvedValue({ error: { message: 'private database failure' } });
    const response = await write(put()); expect(response.status).toBe(503); expect(JSON.stringify(await response.json())).not.toContain('private database');
  });
});

import { describe, expect, it } from 'vitest';
import { planKnowledgeMerge } from '../app/api/lib/knowledge/merge-planner.js';

const clone = value => JSON.parse(JSON.stringify(value));
const origin = r => ({ userId: r.userId, workspaceId: r.workspaceId, sourceTable: r.sourceTable, legacyId: r.legacyId });
const pointer = (r, id) => ({ origin: origin(r), id });
const revision = (id = 'rev', body = 'Complete article', evidenceRank = 70) => ({ id, body, evidenceRank, format: 'markdown', completeness: 'verified_complete' });
const progress = (id, revisionId, confirmedAt, value = 25) => ({ id, revisionId, confirmedAt, value, anchor: { paragraph: 2 }, anchorValid: true });
const cache = (id, revisionId = 'rev', engine = 'engine-1', payload = '译文') => ({ id, revisionId, engine, payload, language: 'zh', kind: 'translation' });
const feedback = (id, confirmedAt, value, phase = 'after_read', version = 'v1') => ({ id, confirmedAt, value, phase, version });
const early = '2026-09-01T01:00:00Z';
const late = '2026-09-02T01:00:00.100Z';
function record(legacyId = 'a', facts = {}) {
  return { userId: 'user', workspaceId: 'space', sourceTable: 'saved_urls', legacyId, sourceVersion: 'row-v1',
    raw: { id: legacyId, title: 'Old title identity', future: { array: [null, '📝', 3], unknown: true } },
    facts: { identity: { kind: 'url', value: 'https://example.com/article', resolution: 'resolved' }, tags: [], starred: null, archived: null,
      annotations: [], revisions: [revision()], progress: [], caches: [], feedback: [], references: [], legacyReadAt: null, current: null, ...facts } };
}
const envelope = (...records) => ({ contractVersion: 1, watermark: { kind: 'frozen_snapshot', token: 'frozen-1' }, records });
const codes = output => output.conflicts.map(c => c.code);
const group = (...records) => planKnowledgeMerge(envelope(...records)).groups[0];
function fixture() {
  const a = record('a', { tags: [' AI ', 'ＡＩ'], starred: true, archived: true, annotations: [{ id: 'note', text: 'my first note', future: { a: 1 } }],
    revisions: [revision('rev', 'Original complete body', 80)], progress: [progress('read', 'rev', early)], caches: [cache('cache')],
    feedback: [feedback('score', early, 99)], references: [{ id: 'task', kind: 'goal', legacyTarget: { sourceTable: 'saved_urls', legacyId: 'b' }, business: { done: false } }],
    legacyReadAt: 'old-local-date-not-completion' });
  const b = record('b', { tags: ['ai', 'AI', ' AI '], starred: false, archived: false, annotations: [{ id: 'note', text: 'my second note' }],
    identity: { kind: 'url', value: 'https://EXAMPLE.com/article?utm_source=clip#p', resolution: 'resolved' },
    revisions: [revision('rev', 'Other complete body', 60)], progress: [progress('read', 'rev', late, 100)], caches: [cache('cache', 'rev', 'engine-1', 'another translation')],
    feedback: [feedback('score', late, 12)], legacyReadAt: '2020-01-01' });
  return [a, b];
}
function assertInvalid(input) {
  let error;
  try { planKnowledgeMerge(input); } catch (caught) { error = caught; }
  expect(error).toBeInstanceOf(Error);
  expect(error.code).toBe('INVALID_MERGE_SNAPSHOT');
  expect(error.message).toBe('Invalid merge snapshot');
}

describe('knowledge merge review contract', () => {
  it('retains two old URL identities and every annotation/history payload with reconciled origins', () => {
    const records = fixture(); const result = planKnowledgeMerge(envelope(...records)); const g = result.groups[0];
    expect(result).toMatchObject({ plannerVersion: 'knowledge-merge-planner-v1', mode: 'dry_run', applied: false, applyReady: false,
      sourceCount: 2, groupCount: 1, preservedSourceCount: 2, lostSourceCount: 0,
      watermark: { kind: 'frozen_snapshot', token: 'frozen-1', verification: 'unverified_adapter_claim' } });
    expect(result.blockers).toEqual(['LEGACY_ADAPTER_REQUIRED', 'WATERMARK_VERIFICATION_REQUIRED', 'APPLY_AND_RESUME_NOT_IMPLEMENTED']);
    expect(g).toMatchObject({ starred: true, archived: false, canonicalTarget: null, current: { basis: 'verified_complete', revision: pointer(records[0], 'rev') },
      selectedProgress: pointer(records[0], 'read'), collectionEvents: [], readCompletions: [], manualIntent: 'unknown' });
    expect(g.progressRelocationCandidates).toEqual([pointer(records[1], 'read')]);
    expect(g.feedbackIndex[0].latest).toEqual(pointer(records[1], 'score'));
    expect(g.references[0]).toEqual({ origin: origin(records[0]), value: records[0].facts.references[0], targetGroupKey: g.groupKey });
    expect(result.conflicts).toEqual([]);
    for (const r of records) {
      expect(result.aliases.find(a => a.origin.legacyId === r.legacyId).raw).toStrictEqual(clone(r.raw));
      expect(g.sources.find(s => s.origin.legacyId === r.legacyId).snapshot).toStrictEqual(clone(r));
      expect(g.history.find(h => h.origin.legacyId === r.legacyId)).toEqual({ origin: origin(r), starred: r.facts.starred,
        archived: r.facts.archived, legacyReadAt: r.facts.legacyReadAt, current: null });
      const counts = result.reconciliation.bySource.find(s => s.origin.legacyId === r.legacyId).counts;
      for (const name of ['tags', 'annotations', 'revisions', 'progress', 'caches', 'feedback', 'references']) {
        expect(g[name].filter(e => e.origin.legacyId === r.legacyId).map(e => e.value)).toStrictEqual(clone(r.facts[name]));
        expect(counts[name]).toEqual({ input: r.facts[name].length, preserved: r.facts[name].length, lost: 0 });
      }
      for (const name of ['sourceSnapshots', 'rawSnapshots', 'aliases', 'history']) expect(counts[name]).toEqual({ input: 1, preserved: 1, lost: 0 });
    }
    expect(result.reconciliation.totals.tags).toEqual({ input: 5, preserved: 5, lost: 0 });
    expect(g.tagIndex).toEqual([{ key: 'ai', displays: [' AI ', 'AI', 'ai', 'ＡＩ'] }]);
    expect(g.tags.map(t => t.key)).toEqual(['ai', 'ai', 'ai', 'ai', 'ai']);
    expect(g.revisions[0].bodyHash).not.toBe(g.revisions[1].bodyHash);
  });

  it('never merges across owner/workspace, title, signed query or pending/unknown identities', () => {
    const records = [record(), { ...record('b'), userId: 'other' }, { ...record('c'), workspaceId: 'other' }];
    for (const [id, value, resolution] of [['d', 'https://example.com/other', 'resolved'], ['e', 'https://example.com/article?sig=a', 'resolved'],
      ['f', 'https://example.com/article?sig=b', 'resolved'], ['g', 'https://example.com/article', 'pending'], ['h', 'https://example.com/article', 'pending']]) {
      records.push(record(id, { identity: { kind: 'url', value, resolution } }));
    }
    records.push(record('i', { identity: null }), record('j', { identity: null }));
    const result = planKnowledgeMerge(envelope(...records));
    expect(result.groupCount).toBe(10); expect(codes(result).filter(c => c === 'IDENTITY_UNRESOLVED')).toHaveLength(4);
  });

  it('groups exact opaque platform identities with collision-safe scope tuples', () => {
    const p = (id, platform, value) => record(id, { identity: { kind: 'platform_id', platform, value } });
    expect(planKnowledgeMerge(envelope(p('a', 'X', 'Ab'), p('b', 'X', 'Ab'), p('c', 'X', 'ab'), p('d', 'x', 'Ab'))).groupCount).toBe(3);
    const a = { ...record('a'), userId: 'a|b', workspaceId: 'c' }; const b = { ...record('a'), userId: 'a', workspaceId: 'b|c' };
    expect(planKnowledgeMerge(envelope(a, b)).groupCount).toBe(2);
  });

  it.each([[false, false, false], [false, null, null], [null, null, null], [true, null, true]])('star history %j/%j gives %j', (a, b, expected) => {
    expect(group(record('a', { starred: a }), record('b', { starred: b })).starred).toBe(expected);
  });
  it.each([[true, true, true], [true, null, null], [null, null, null], [false, null, false]])('archive history %j/%j gives %j', (a, b, expected) => {
    expect(group(record('a', { archived: a }), record('b', { archived: b })).archived).toBe(expected);
  });

  it('blocks equally trusted different bytes or formats but retains all revisions', () => {
    for (const second of [revision('other', 'different'), { ...revision('other'), format: 'html' }]) {
      const result = planKnowledgeMerge(envelope(record('a'), record('b', { revisions: [second] })));
      expect(result.groups[0].current).toBeNull(); expect(result.groups[0].revisions).toHaveLength(2);
      expect(codes(result)).toContain('CURRENT_REVISION_CONFLICT');
    }
    const a = record(); expect(group(a, record('b')).current.revision).toEqual(pointer(a, 'rev'));
  });

  it('protects known verified current despite a higher ranked legacy candidate', () => {
    const a = record('a', { current: { canonicalId: 'canonical', revisionId: 'rev', verified: true }, revisions: [revision('rev', 'protected', 1)] });
    const g = group(a, record('b', { revisions: [revision('rev', 'higher', 100)] }));
    expect(g.current).toEqual({ canonicalId: 'canonical', revision: pointer(a, 'rev'), basis: 'protected_existing' });
  });

  it('blocks competing canonical targets, unknown existing bytes and ambiguous protected scoped pointers', () => {
    const a = record('a', { current: { canonicalId: 'one', revisionId: 'rev', verified: true } });
    const b = record('b', { current: { canonicalId: 'two', revisionId: 'rev', verified: true } });
    let result = planKnowledgeMerge(envelope(a, b));
    expect(result.groups[0].canonicalTarget).toBeNull(); expect(result.groups[0].current).toBeNull(); expect(codes(result)).toContain('CANONICAL_TARGET_CONFLICT');
    b.facts.current.canonicalId = 'one'; result = planKnowledgeMerge(envelope(a, b));
    expect(result.groups[0].current).toBeNull(); expect(codes(result)).toContain('CURRENT_REFERENCE_UNRESOLVED');
    a.facts.current.revisionId = 'absent'; result = planKnowledgeMerge(envelope(a));
    expect(result.groups[0].current).toBeNull(); expect(result.groups[0].revisions).toHaveLength(1); expect(codes(result)).toContain('CURRENT_REFERENCE_UNRESOLVED');
  });

  it('never promotes partial or unknown content, or fabricates collection/read history', () => {
    const a = record('a', { revisions: [{ ...revision('p', 'partial', 100), completeness: 'partial' }, { ...revision('u'), completeness: 'unknown' }],
      legacyReadAt: late, progress: [progress('read', 'p', late, 100)] });
    const result = planKnowledgeMerge(envelope(a)); const g = result.groups[0];
    expect(g.current).toBeNull(); expect(g.selectedProgress).toBeNull(); expect(codes(result)).toContain('NO_VERIFIED_CURRENT');
    expect(g).toMatchObject({ collectionEvents: [], readCompletions: [], manualIntent: 'unknown' }); expect(g.history[0].legacyReadAt).toBe(late);
  });

  it('uses latest valid progress only on the exact selected origin/revision and retains relocation candidates', () => {
    const a = record('a', { revisions: [revision(), revision('second', 'Complete article', 60)], progress: [progress('old', 'rev', early),
      progress('latest', 'rev', late, 30), progress('other-rev', 'second', late, 99), { ...progress('bad-anchor', 'rev', late, 100), anchorValid: false },
      { ...progress('no-anchor', 'rev', late), anchor: null }, progress('unconfirmed', 'rev', null), progress('missing', 'absent', late)] });
    const b = record('b', { progress: [progress('same-bytes', 'rev', late, 100)] });
    const result = planKnowledgeMerge(envelope(a, b)); const g = result.groups[0];
    expect(g.selectedProgress).toEqual(pointer(a, 'latest'));
    expect(g.progressRelocationCandidates).toEqual([pointer(a, 'other-rev'), pointer(a, 'missing'), pointer(b, 'same-bytes')]);
    expect(codes(result)).toContain('PROGRESS_REFERENCE_UNRESOLVED'); expect(g.progress).toHaveLength(8);
  });

  it('refuses tied latest progress values or anchors, comparing instants rather than timestamp spelling', () => {
    for (const change of [{ value: 90 }, { anchor: { paragraph: 3 } }]) {
      const a = record('a', { progress: [progress('one', 'rev', '2026-09-01T01:00:00Z'), { ...progress('two', 'rev', '2026-09-01T01:00:00.000Z'), ...change }] });
      const result = planKnowledgeMerge(envelope(a)); expect(result.groups[0].selectedProgress).toBeNull(); expect(codes(result)).toContain('PROGRESS_CONFLICT');
    }
  });

  it.each(['2026-02-30T00:00:00Z', '2026-04-31T00:00:00Z', '2026-01-01T24:00:00Z', '2026-01-01T00:00:60Z',
    '2026-01-01T00:00:00.0001Z', '2026-01-01T00:00:00+00:00', '0000-01-01T00:00:00Z', 'yesterday'])('rejects invalid confirmed date %s in both collections', timestamp => {
    assertInvalid(envelope(record('a', { progress: [progress('p', 'rev', timestamp)] })));
    assertInvalid(envelope(record('a', { feedback: [feedback('f', timestamp, 1)] })));
  });

  it('accepts real leap dates and subsecond UTC timestamps', () => {
    const a = record('a', { progress: [progress('p', 'rev', '2024-02-29T01:00:00.01Z'), progress('q', 'rev', '2024-02-29T01:00:00.1Z')] });
    expect(group(a).selectedProgress).toEqual(pointer(a, 'q'));
  });

  it('keeps null-time and any equal-time feedback ambiguity unresolved, never maximizing score', () => {
    for (const entries of [[feedback('a', null, 100), feedback('b', late, 10)],
      [feedback('a', early, 100), feedback('b', early, 50), feedback('c', late, 10)]]) {
      const result = planKnowledgeMerge(envelope(record('a', { feedback: entries })));
      expect(result.groups[0].feedbackIndex[0].latest).toBeNull(); expect(codes(result)).toContain('FEEDBACK_CONFLICT');
      expect(result.groups[0].feedback).toHaveLength(entries.length);
    }
    const a = record('a', { feedback: [feedback('high', early, 100), feedback('low', late, 1),
      feedback('bucket1', null, 8, 'a|b', 'c'), feedback('bucket2', late, 9, 'a', 'b|c')] });
    const g = group(a); expect(g.feedbackIndex).toHaveLength(3);
    expect(g.feedbackIndex.find(b => b.phase === 'after_read').latest).toEqual(pointer(a, 'low'));
    expect(g.feedbackIndex.find(b => b.phase === 'a').latest).toEqual(pointer(a, 'bucket2'));
  });

  it('separates caches by origin, revision, language, engine and kind, retaining conflicting payloads', () => {
    const a = record('a', { revisions: [revision(), revision('r2')], caches: [cache('one'), cache('two', 'rev', 'engine-1', 'different'),
      cache('engine', 'rev', 'engine-2'), cache('revision', 'r2'), { ...cache('language'), language: 'en' },
      { ...cache('kind'), kind: 'tts' }, cache('missing', 'absent')] });
    const b = record('b', { caches: [cache('one')] }); const result = planKnowledgeMerge(envelope(a, b)); const g = result.groups[0];
    expect(g.caches).toHaveLength(8); expect(g.cacheIndex).toHaveLength(7);
    expect(codes(result).filter(c => c === 'CACHE_CONFLICT')).toHaveLength(1); expect(codes(result)).toContain('CACHE_REFERENCE_UNRESOLVED');
    expect(g.cacheIndex.find(b => b.key.revisionId === 'absent').revisionResolved).toBe(false);
  });

  it('retains a missing business reference and never resolves through another owner or workspace', () => {
    const a = record('a', { references: [{ id: 'goal', kind: 'goal', legacyTarget: { sourceTable: 'saved_urls', legacyId: 'missing' },
      origin: 'payload-origin', targetGroupKey: 'payload-key', title: 'Keep goal', nested: { task: true } }] });
    const result = planKnowledgeMerge(envelope(a, { ...record('missing'), userId: 'other' }, { ...record('missing'), workspaceId: 'other' }));
    const ref = result.groups.flatMap(g => g.references)[0];
    expect(ref.value).toEqual(a.facts.references[0]); expect(ref.targetGroupKey).toBeNull(); expect(codes(result)).toContain('REFERENCE_UNRESOLVED');
  });

  it('fingerprints the full source/version/watermark, leaving identity keys stable across content changes', () => {
    const snapshot = envelope(record()); const before = planKnowledgeMerge(snapshot);
    for (const mutate of [r => { r.raw.future.new = 'changed'; }, r => { r.sourceVersion = 'v2'; }, r => { r.facts.annotations.push({ id: 'new', body: 'note' }); }]) {
      const changed = clone(snapshot); mutate(changed.records[0]); const after = planKnowledgeMerge(changed);
      expect(after.sourceFingerprint).not.toBe(before.sourceFingerprint); expect(after.aliases[0].snapshotHash).not.toBe(before.aliases[0].snapshotHash);
      expect(after.groups[0].groupKey).toBe(before.groups[0].groupKey);
    }
    snapshot.watermark = { kind: 'change_log', token: 'later' }; const after = planKnowledgeMerge(snapshot);
    expect(after.sourceFingerprint).not.toBe(before.sourceFingerprint); expect(after.aliases[0].snapshotHash).toBe(before.aliases[0].snapshotHash); expect(after.applyReady).toBe(false);
  });

  it('is byte deterministic under record/object permutations without input mutation or output aliasing', () => {
    const input = envelope(...fixture()); input.records[0].raw = JSON.parse('{"__proto__":{"safe":true},"2":"two","1":"one","z":[1,2],"a":3}');
    const before = clone(input);
    const reverseKeys = value => Array.isArray(value) ? value.map(reverseKeys) : value && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value).reverse().map(([k, v]) => [k, reverseKeys(v)])) : value;
    const first = planKnowledgeMerge(input); const permuted = reverseKeys(clone(input)); permuted.records.reverse();
    expect(JSON.stringify(planKnowledgeMerge(permuted))).toBe(JSON.stringify(first)); expect(input).toStrictEqual(before);
    first.aliases[0].raw.z.push(99); first.groups[0].sources[0].snapshot.facts.annotations[0].text = 'edited'; first.groups[0].annotations[0].value.future.a = 42;
    expect(input).toStrictEqual(before); expect(planKnowledgeMerge(input).aliases[0].raw).toStrictEqual(before.records[0].raw);
  });

  it('accepts empty snapshots and retains JSON scalars, shared objects and escaped Unicode without hash collisions', () => {
    expect(planKnowledgeMerge(envelope())).toMatchObject({ sourceCount: 0, groupCount: 0, preservedSourceCount: 0, lostSourceCount: 0, groups: [], aliases: [], applyReady: false });
    for (const raw of [null, false, 7, 'text', [], Object.assign(Object.create(null), { ok: true })]) {
      const a = record(); a.raw = raw; expect(group(a).sources[0].snapshot.raw).toEqual(clone(raw));
    }
    const a = record(); const shared = { okay: 1 }; a.raw = { a: shared, b: shared }; expect(group(a).sources[0].snapshot.raw).toEqual(a.raw);
    expect(group(record('a', { revisions: [revision('rev', '\ud800')] })).revisions[0].bodyHash)
      .not.toBe(group(record('a', { revisions: [revision('rev', '\ud801')] })).revisions[0].bodyHash);
  });

  it('rejects duplicate legacy tuples and IDs within each collection, but allows scoped collisions', () => {
    const a = record(); assertInvalid(envelope(a, clone(a)));
    for (const name of ['annotations', 'revisions', 'progress', 'caches', 'feedback', 'references']) {
      const r = fixture()[0]; r.facts[name].push(clone(r.facts[name][0])); assertInvalid(envelope(r));
    }
    expect(planKnowledgeMerge(envelope(...fixture())).sourceCount).toBe(2);
  });

  it('requires every normalized field and rejects extra fields outside arbitrary JSON payloads', () => {
    const a = envelope(record());
    for (const path of [[], ['watermark'], ['records', 0], ['records', 0, 'facts'], ['records', 0, 'facts', 'identity'], ['records', 0, 'facts', 'revisions', 0]]) {
      const object = path.reduce((o, k) => o[k], a);
      for (const key of Object.keys(object)) { const bad = clone(a); delete path.reduce((o, k) => o[k], bad)[key]; assertInvalid(bad); }
      const bad = clone(a); path.reduce((o, k) => o[k], bad).unexpected = true; assertInvalid(bad);
    }
    const bad = clone(a); bad.records[0].sourceVersion = ' '; assertInvalid(bad); bad.records[0].sourceVersion = 'v1'; bad.contractVersion = 2; assertInvalid(bad);
  });

  it('rejects invalid nested field types and normalized additions', () => {
    const mutations = [r => { r.userId = 123; }, r => { r.facts.tags = [3]; }, r => { r.facts.starred = 1; }, r => { r.facts.archived = 'false'; },
      r => { r.facts.identity.value = 'file:///private'; }, r => { r.facts.identity.resolution = 'unknown'; }, r => { r.facts.revisions[0].evidenceRank = 101; },
      r => { r.facts.revisions[0].evidenceRank = 1.5; }, r => { r.facts.progress[0].anchor = []; }, r => { r.facts.progress[0].anchorValid = 'true'; },
      r => { r.facts.progress[0].extra = true; }, r => { r.facts.caches[0].kind = 'summary'; }, r => { r.facts.caches[0].engine = ''; },
      r => { r.facts.feedback[0].version = 1; }, r => { r.facts.references[0].legacyTarget.extra = true; }, r => { r.facts.annotations[0].id = ''; },
      r => { r.facts.current = { canonicalId: 'c', revisionId: 'rev', verified: true, extra: true }; }];
    for (const mutate of mutations) { const r = fixture()[0]; mutate(r); assertInvalid(envelope(r)); }
  });

  it('rejects all lossy/non-JSON inputs without invoking getters or leaking payload in errors', () => {
    const sparse = []; sparse[2] = 1; const arrayExtra = [1]; arrayExtra.extra = true; const cycle = {}; cycle.self = cycle; let getterCalls = 0;
    const accessor = Object.defineProperty({}, 'secret', { enumerable: true, get() { getterCalls++; throw new Error('secret-body'); } });
    const hidden = Object.defineProperty({}, 'hidden', { value: 'secret-body' }); const symbolKey = { [Symbol('private')]: 'secret-body' };
    for (const raw of [undefined, NaN, Infinity, -Infinity, -0, 1n, () => {}, Symbol('secret'), new Date(), new (class Row {})(),
      sparse, arrayExtra, cycle, accessor, hidden, symbolKey, { toJSON() { throw new Error('secret-body'); } }]) {
      const r = record(); r.raw = raw; assertInvalid(envelope(r));
    }
    const outer = Object.defineProperty({}, 'contractVersion', { get() { getterCalls++; return 1; } }); assertInvalid(outer); expect(getterCalls).toBe(0);
  });

  it('enforces fixed record and nesting bounds', () => {
    assertInvalid(envelope(...Array.from({ length: 5001 }, (_, i) => record(String(i)))));
    const a = record(); let nested = a.raw; for (let i = 0; i < 105; i++) nested = nested.next = {}; assertInvalid(envelope(a));
  });

  it('keeps retained source snapshots independent of editable review projections', () => {
    const input = envelope(...fixture()); const result = planKnowledgeMerge(input); const g = result.groups[0];
    g.annotations[0].value.text = 'review edit';
    result.aliases[0].raw.future.array.push('review edit');
    g.current.revision.origin.legacyId = 'review edit';
    expect(g.sources[0].snapshot).toStrictEqual(input.records[0]);
    expect(g.sources[0].origin).toStrictEqual(origin(input.records[0]));
    expect(g.history[0].origin).toStrictEqual(origin(input.records[0]));
  });

  it('orders tag index keys lexically, including escaped display characters', () => {
    const g = group(record('a', { tags: ['a', '\\b', '"b', '#b'] }));
    expect(g.tagIndex.map(entry => entry.key)).toEqual(['"b', '#b', '\\b', 'a']);
  });

  it('resolves a later source in another group and scopes table/id tuples without separator collisions', () => {
    const a = record('a', { references: [
      { id: 'valid', kind: 'task', legacyTarget: { sourceTable: 'table|x', legacyId: 'y' }, body: { keep: true } },
      { id: 'distinct', kind: 'task', legacyTarget: { sourceTable: 'table', legacyId: 'x|y' } },
    ] });
    const b = { ...record('y', { identity: { kind: 'platform_id', platform: 'Book', value: 'ID' } }), sourceTable: 'table|x' };
    const result = planKnowledgeMerge(envelope(a, b));
    const g = result.groups.find(entry => entry.sources.some(s => s.origin.legacyId === 'a'));
    expect(g.references[0].targetGroupKey).toBe(result.aliases.find(entry => entry.origin.legacyId === 'y').groupKey);
    expect(g.references[0].targetGroupKey).not.toBe(g.groupKey);
    expect(g.references[1].targetGroupKey).toBeNull();
    expect(JSON.stringify(result.conflicts)).not.toContain('keep');
  });

  it('does not protect unverified current or treat protected partial bytes as verified complete', () => {
    const a = record('a', { current: { canonicalId: 'c', revisionId: 'rev', verified: false }, revisions: [revision('rev', 'old', 1)] });
    const b = record('b', { revisions: [revision('rev', 'new', 100)] });
    expect(group(a, b).current).toEqual({ canonicalId: 'c', revision: pointer(b, 'rev'), basis: 'verified_complete' });
    a.facts.current.verified = true; a.facts.revisions[0].completeness = 'partial';
    const g = group(a, b);
    expect(g.current).toEqual({ canonicalId: 'c', revision: pointer(a, 'rev'), basis: 'protected_existing' });
    expect(g.revisions[0].value.completeness).toBe('partial');
  });

  it('retains identical entries in a cache bucket and selects deterministic equivalent progress/feedback', () => {
    const a = record('a', { caches: [cache('b'), cache('a')], progress: [progress('b', 'rev', late), progress('a', 'rev', late)],
      feedback: [feedback('b', late, { score: 5 }), feedback('a', late, { score: 5 })] });
    const result = planKnowledgeMerge(envelope(a)); const g = result.groups[0];
    expect(g.caches).toHaveLength(2); expect(g.cacheIndex[0].entries).toEqual([pointer(a, 'b'), pointer(a, 'a')]);
    expect(g.selectedProgress).toEqual(pointer(a, 'a')); expect(g.feedbackIndex[0].latest).toEqual(pointer(a, 'a'));
    expect(result.conflicts).toEqual([]);
  });

  it('accepts the 5000-record boundary and rejects byte/node excess without truncation', () => {
    const input = envelope(...Array.from({ length: 5000 }, (_, i) => record(String(i), { revisions: [] })));
    const result = planKnowledgeMerge(input);
    expect(result.preservedSourceCount).toBe(5000); expect(result.reconciliation.totals.rawSnapshots).toEqual({ input: 5000, preserved: 5000, lost: 0 });
    const a = record(); a.raw = 'x'.repeat(64 * 1024 * 1024 + 1); assertInvalid(envelope(a));
    a.raw = Array(1_000_001).fill(null); assertInvalid(envelope(a));
  });
});


describe('malformed URL identity cannot merge', () => {
  it.each([0xd800, 0xdc00, 0].flatMap(code => ['resolved', 'pending'].map(resolution => [code, resolution])))('rejects code unit %s in %s URL identities', (code, resolution) => {
    const bad = record('bad', { identity: { kind: 'url', value: 'https://example.com/' + String.fromCharCode(code), resolution } });
    const replacement = record('replacement', { identity: { kind: 'url', value: 'https://example.com/\ufffd', resolution: 'resolved' } });
    assertInvalid(envelope(bad, replacement));
  });
  it('retains valid replacement characters in URLs', () => {
    const input = record('replacement', { identity: { kind: 'url', value: 'https://example.com/\ufffd', resolution: 'resolved' } });
    expect(group(input).identity.value).toBe('https://example.com/%EF%BF%BD');
  });
  it('preserves malformed legacy text in raw snapshots without using it as URL identity', () => {
    const input = record('raw'); input.raw.legacyUrl = 'https://example.com/' + String.fromCharCode(0xd800,0);
    expect(planKnowledgeMerge(envelope(input)).aliases[0].raw).toStrictEqual(input.raw);
  });
});

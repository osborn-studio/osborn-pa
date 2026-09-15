import { createHash } from 'node:crypto';
import { normalizeCaptureUrl } from './capture-contract.js';

// Review-only contract. See docs/refactor/knowledge-merge-planner.md before
// changing semantics: hashes and decisions are versioned together.
const PLANNER_VERSION = 'knowledge-merge-planner-v1';
const MAX_RECORDS = 5000;
const MAX_JSON_BYTES = 64 * 1024 * 1024;
const MAX_JSON_NODES = 1_000_000;
const MAX_JSON_DEPTH = 100;
const COLLECTIONS = ['tags', 'annotations', 'revisions', 'progress', 'caches', 'feedback', 'references'];
const COUNT_NAMES = ['sourceSnapshots', 'rawSnapshots', 'aliases', 'history', ...COLLECTIONS];
const ORIGIN_FIELDS = ['userId', 'workspaceId', 'sourceTable', 'legacyId'];
const invalid = () => { throw Object.assign(new Error('Invalid merge snapshot'), { code: 'INVALID_MERGE_SNAPSHOT' }); };
const requireValue = condition => { if (!condition) invalid(); };
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const originOf = record => Object.fromEntries(ORIGIN_FIELDS.map(key => [key, record[key]]));
const tuple = origin => ORIGIN_FIELDS.map(key => origin[key]);
function compareOrigins(a, b) {
  for (const key of ORIGIN_FIELDS) { const order = compare(a[key], b[key]); if (order) return order; }
  return 0;
}
// Serialize keys explicitly: JSON.stringify alone reorders integer-looking keys.
function canonicalJSON(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJSON).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJSON(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
const hash = value => createHash('sha256').update(canonicalJSON(value), 'utf8').digest('hex');
const originKey = origin => canonicalJSON(tuple(origin));
const revisionKey = (origin, id) => canonicalJSON([tuple(origin), id]);
const pointer = entry => ({ origin: entry.origin, id: entry.value.id });
const compareEntries = (a, b) => compareOrigins(a.origin, b.origin) || compare(a.value.id, b.value.id);

// The artifact contains repeated projections of validated data. Clone each
// occurrence so editing a projection cannot mutate the retained source snapshot.
function independentOutput(value) {
  if (Array.isArray(value)) return value.map(independentOutput);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, independentOutput(item)]));
  }
  return value;
}

// Inspect descriptors before reading values. Never invoke caller accessors or
// serialization hooks. Clone each occurrence, permitting shared acyclic JSON.
function cloneJSON(input) {
  let nodes = 0;
  let bytes = 0;
  const ancestors = new WeakSet();
  function charge(text) {
    bytes += Buffer.byteLength(text, 'utf8');
    requireValue(bytes <= MAX_JSON_BYTES);
  }
  function visit(value, depth) {
    requireValue(++nodes <= MAX_JSON_NODES);
    if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') {
      if (typeof value === 'number') requireValue(Number.isFinite(value) && !Object.is(value, -0));
      // Reject huge strings before allocating their escaped encoding.
      if (typeof value === 'string') requireValue(value.length <= MAX_JSON_BYTES);
      charge(JSON.stringify(value));
      return value;
    }
    requireValue(typeof value === 'object' && depth < MAX_JSON_DEPTH && !ancestors.has(value));
    const array = Array.isArray(value);
    const prototype = Object.getPrototypeOf(value);
    requireValue(array ? prototype === Array.prototype : prototype === Object.prototype || prototype === null);
    const keys = Reflect.ownKeys(value);
    requireValue(keys.every(key => typeof key === 'string'));
    ancestors.add(value);
    let result;
    if (array) {
      const length = Object.getOwnPropertyDescriptor(value, 'length').value;
      requireValue(length <= MAX_JSON_NODES && keys.length === length + 1);
      result = [];
      charge('[]');
      for (let i = 0; i < length; i++) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
        requireValue(descriptor && descriptor.enumerable && Object.hasOwn(descriptor, 'value'));
        if (i) charge(',');
        result.push(visit(descriptor.value, depth + 1));
      }
    } else {
      result = {};
      charge('{}');
      for (const [index, key] of keys.sort().entries()) {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        requireValue(descriptor.enumerable && Object.hasOwn(descriptor, 'value'));
        if (index) charge(',');
        requireValue(key.length <= MAX_JSON_BYTES);
        charge(JSON.stringify(key)); charge(':');
        Object.defineProperty(result, key, { value: visit(descriptor.value, depth + 1), enumerable: true, writable: true, configurable: true });
      }
    }
    ancestors.delete(value);
    return result;
  }
  return visit(input, 0);
}

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const string = value => requireValue(typeof value === 'string');
const id = value => requireValue(typeof value === 'string' && value.trim().length > 0);
const boolean = value => requireValue(typeof value === 'boolean');
const nullableBoolean = value => requireValue(value === null || typeof value === 'boolean');
const choice = (value, choices) => requireValue(choices.includes(value));
function fields(value, names, allowAdditional = false) {
  requireValue(object(value) && names.every(name => Object.hasOwn(value, name)) && (allowAdditional || Object.keys(value).length === names.length));
}
function timestamp(value) {
  if (value === null) return;
  requireValue(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value));
  const parsed = new Date(value);
  requireValue(Number.isFinite(parsed.getTime()) && parsed.getUTCFullYear() >= 1 && parsed.toISOString().slice(0, 19) === value.slice(0, 19));
}
function validateEntry(name, entry) {
  const names = {
    annotations: ['id'],
    revisions: ['id', 'body', 'format', 'completeness', 'evidenceRank'],
    progress: ['id', 'revisionId', 'anchor', 'anchorValid', 'confirmedAt', 'value'],
    caches: ['id', 'revisionId', 'language', 'engine', 'kind', 'payload'],
    feedback: ['id', 'phase', 'version', 'confirmedAt', 'value'],
    references: ['id', 'kind', 'legacyTarget'],
  };
  fields(entry, names[name], name === 'annotations' || name === 'references');
  id(entry.id);
  if (name === 'revisions') {
    string(entry.body); choice(entry.format, ['markdown', 'text', 'html']);
    choice(entry.completeness, ['verified_complete', 'partial', 'unknown']);
    requireValue(Number.isInteger(entry.evidenceRank) && entry.evidenceRank >= 0 && entry.evidenceRank <= 100);
  } else if (name === 'progress') {
    id(entry.revisionId); requireValue(entry.anchor === null || object(entry.anchor)); boolean(entry.anchorValid); timestamp(entry.confirmedAt);
  } else if (name === 'caches') {
    id(entry.revisionId); id(entry.language); id(entry.engine); choice(entry.kind, ['translation', 'tts']);
  } else if (name === 'feedback') {
    id(entry.phase); id(entry.version); timestamp(entry.confirmedAt);
  } else if (name === 'references') {
    id(entry.kind); fields(entry.legacyTarget, ['sourceTable', 'legacyId']); id(entry.legacyTarget.sourceTable); id(entry.legacyTarget.legacyId);
  }
}
function validateSnapshot(snapshot) {
  fields(snapshot, ['contractVersion', 'watermark', 'records']); requireValue(snapshot.contractVersion === 1);
  fields(snapshot.watermark, ['kind', 'token']); choice(snapshot.watermark.kind, ['frozen_snapshot', 'change_log']); id(snapshot.watermark.token);
  requireValue(Array.isArray(snapshot.records) && snapshot.records.length <= MAX_RECORDS);
  const seen = new Set();
  for (const record of snapshot.records) {
    fields(record, [...ORIGIN_FIELDS, 'sourceVersion', 'raw', 'facts']);
    ORIGIN_FIELDS.forEach(key => id(record[key])); id(record.sourceVersion);
    const key = originKey(record); requireValue(!seen.has(key)); seen.add(key);
    const facts = record.facts;
    fields(facts, ['identity', ...COLLECTIONS, 'starred', 'archived', 'legacyReadAt', 'current']);
    if (facts.identity !== null) {
      requireValue(object(facts.identity));
      if (facts.identity.kind === 'url') {
        fields(facts.identity, ['kind', 'value', 'resolution']); string(facts.identity.value);
        // Match capture's text boundary before WHATWG URL replaces malformed Unicode.
        requireValue(facts.identity.value.isWellFormed() && !facts.identity.value.includes('\0'));
        choice(facts.identity.resolution, ['resolved', 'pending']); normalizeCaptureUrl(facts.identity.value);
      } else {
        fields(facts.identity, ['kind', 'platform', 'value']); requireValue(facts.identity.kind === 'platform_id');
        id(facts.identity.platform); id(facts.identity.value);
      }
    }
    nullableBoolean(facts.starred); nullableBoolean(facts.archived);
    requireValue(facts.legacyReadAt === null || typeof facts.legacyReadAt === 'string');
    if (facts.current !== null) {
      fields(facts.current, ['canonicalId', 'revisionId', 'verified']); id(facts.current.canonicalId); id(facts.current.revisionId); boolean(facts.current.verified);
    }
    for (const name of COLLECTIONS) {
      requireValue(Array.isArray(facts[name]));
      const ids = new Set();
      for (const entry of facts[name]) {
        if (name === 'tags') { string(entry); continue; }
        validateEntry(name, entry); requireValue(!ids.has(entry.id)); ids.add(entry.id);
      }
    }
  }
}

function identityOf(record) {
  const identity = record.facts.identity;
  if (identity?.kind === 'platform_id') return { kind: identity.kind, platform: identity.platform, value: identity.value };
  if (identity?.resolution === 'resolved') return { kind: 'url', value: normalizeCaptureUrl(identity.value) };
  return { kind: 'unresolved', origin: originOf(record) };
}
function buckets(entries, keyOf) {
  const index = new Map();
  for (const entry of entries) {
    const key = canonicalJSON(keyOf(entry));
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(entry);
  }
  return [...index.entries()].sort(([a], [b]) => compare(a, b)).map(([, values]) => values);
}
function currentDecision(group, revisions, conflict) {
  const claims = group.history.filter(entry => entry.current !== null);
  const canonicalIds = new Set(claims.map(entry => entry.current.canonicalId));
  group.canonicalTarget = canonicalIds.size === 1 ? claims[0].current.canonicalId : null;
  const targetConflict = canonicalIds.size > 1;
  if (targetConflict) conflict('CANONICAL_TARGET_CONFLICT', claims);
  const missing = claims.filter(entry => !revisions.has(revisionKey(entry.origin, entry.current.revisionId)));
  const protectedClaims = claims.filter(entry => entry.current.verified);
  const protectedKeys = new Set(protectedClaims.map(entry => revisionKey(entry.origin, entry.current.revisionId)));
  if (missing.length || protectedKeys.size > 1) {
    conflict('CURRENT_REFERENCE_UNRESOLVED', [...missing, ...protectedClaims]);
    return null;
  }
  if (targetConflict) return null;
  if (protectedClaims.length) {
    const claim = protectedClaims[0];
    return { canonicalId: group.canonicalTarget, revision: { origin: claim.origin, id: claim.current.revisionId }, basis: 'protected_existing' };
  }
  const eligible = group.revisions.filter(entry => entry.value.completeness === 'verified_complete');
  if (!eligible.length) { conflict('NO_VERIFIED_CURRENT', group.sources); return null; }
  const rank = eligible.reduce((max, entry) => Math.max(max, entry.value.evidenceRank), -1);
  const best = eligible.filter(entry => entry.value.evidenceRank === rank).sort(compareEntries);
  if (new Set(best.map(entry => canonicalJSON([entry.bodyHash, entry.value.format]))).size > 1) {
    conflict('CURRENT_REVISION_CONFLICT', best); return null;
  }
  return { canonicalId: group.canonicalTarget, revision: pointer(best[0]), basis: 'verified_complete' };
}
function progressDecision(group, revisions, conflict) {
  const selectedKey = group.current ? revisionKey(group.current.revision.origin, group.current.revision.id) : null;
  const eligible = [];
  group.progressRelocationCandidates = [];
  for (const entry of group.progress) {
    const key = revisionKey(entry.origin, entry.value.revisionId);
    if (!revisions.has(key)) conflict('PROGRESS_REFERENCE_UNRESOLVED', [entry]);
    if (key !== selectedKey) group.progressRelocationCandidates.push(pointer(entry));
    if (key === selectedKey && revisions.has(key) && entry.value.confirmedAt !== null && entry.value.anchorValid && entry.value.anchor !== null) eligible.push(entry);
  }
  if (!eligible.length) return null;
  const latestTime = eligible.reduce((max, entry) => Math.max(max, Date.parse(entry.value.confirmedAt)), -Infinity);
  const latest = eligible.filter(entry => Date.parse(entry.value.confirmedAt) === latestTime).sort(compareEntries);
  if (new Set(latest.map(entry => canonicalJSON([entry.value.value, entry.value.anchor]))).size > 1) {
    conflict('PROGRESS_CONFLICT', latest); return null;
  }
  return pointer(latest[0]);
}
function cacheDecisions(group, revisions, conflict) {
  const keyOf = entry => ({ origin: entry.origin, revisionId: entry.value.revisionId, language: entry.value.language, engine: entry.value.engine, kind: entry.value.kind });
  return buckets(group.caches, keyOf).map(entries => {
    const key = keyOf(entries[0]);
    const revisionResolved = revisions.has(revisionKey(key.origin, key.revisionId));
    if (!revisionResolved) conflict('CACHE_REFERENCE_UNRESOLVED', entries);
    if (new Set(entries.map(entry => canonicalJSON(entry.value.payload))).size > 1) conflict('CACHE_CONFLICT', entries);
    return { key, revisionResolved, entries: entries.map(pointer) };
  });
}
function feedbackDecisions(group, conflict) {
  return buckets(group.feedback, entry => [entry.value.phase, entry.value.version]).map(entries => {
    const times = new Map();
    let ambiguous = false;
    let latestTime = -Infinity;
    for (const entry of entries) {
      if (entry.value.confirmedAt === null) { ambiguous = true; continue; }
      const time = Date.parse(entry.value.confirmedAt);
      const value = canonicalJSON(entry.value.value);
      if (times.has(time) && times.get(time) !== value) ambiguous = true;
      times.set(time, value); latestTime = Math.max(latestTime, time);
    }
    if (ambiguous) conflict('FEEDBACK_CONFLICT', entries);
    const latest = ambiguous ? null : pointer(entries.filter(entry => Date.parse(entry.value.confirmedAt) === latestTime).sort(compareEntries)[0]);
    return { phase: entries[0].value.phase, version: entries[0].value.version, entries: entries.map(pointer), latest };
  });
}
function finishGroup(group, aliases, conflicts) {
  const conflict = (code, entries) => {
    const origins = new Map(entries.map(entry => [originKey(entry.origin), entry.origin]));
    conflicts.push({ code, groupKey: group.groupKey, origins: [...origins.values()].sort(compareOrigins) });
  };
  if (group.identity.kind === 'unresolved') conflict('IDENTITY_UNRESOLVED', group.sources);
  group.starred = group.history.some(entry => entry.starred === true) ? true : group.history.every(entry => entry.starred === false) ? false : null;
  group.archived = group.history.some(entry => entry.archived === false) ? false : group.history.every(entry => entry.archived === true) ? true : null;
  group.tags = group.tags.map(entry => ({ ...entry, key: entry.value.normalize('NFKC').trim().toLowerCase() }));
  group.tagIndex = buckets(group.tags, entry => entry.key)
    .map(entries => ({ key: entries[0].key, displays: [...new Set(entries.map(entry => entry.value))].sort() }))
    .sort((a, b) => compare(a.key, b.key));
  group.revisions = group.revisions.map(entry => ({ ...entry, bodyHash: hash(entry.value.body) }));
  const revisions = new Map(group.revisions.map(entry => [revisionKey(entry.origin, entry.value.id), entry]));
  group.current = currentDecision(group, revisions, conflict);
  group.selectedProgress = progressDecision(group, revisions, conflict);
  group.cacheIndex = cacheDecisions(group, revisions, conflict);
  group.feedbackIndex = feedbackDecisions(group, conflict);
  group.references = group.references.map(entry => {
    const target = { ...entry.origin, ...entry.value.legacyTarget };
    const targetGroupKey = aliases.get(originKey(target))?.groupKey ?? null;
    if (targetGroupKey === null) conflict('REFERENCE_UNRESOLVED', [entry]);
    return { ...entry, targetGroupKey };
  });
}

function reconcile(records, groups, aliases) {
  const retained = new Map(records.map(record => [originKey(record), Object.fromEntries(COUNT_NAMES.map(name => [name, 0]))]));
  const count = (origin, name) => { retained.get(originKey(origin))[name]++; };
  for (const group of groups) {
    for (const source of group.sources) {
      count(source.origin, 'sourceSnapshots');
      if (Object.hasOwn(source.snapshot, 'raw')) count(source.origin, 'rawSnapshots');
    }
    for (const entry of group.history) count(entry.origin, 'history');
    for (const name of COLLECTIONS) for (const entry of group[name]) count(entry.origin, name);
  }
  for (const alias of aliases) count(alias.origin, 'aliases');
  const totals = Object.fromEntries(COUNT_NAMES.map(name => [name, { input: 0, preserved: 0, lost: 0 }]));
  const bySource = records.map(record => {
    const counts = {};
    for (const name of COUNT_NAMES) {
      const input = COLLECTIONS.includes(name) ? record.facts[name].length : 1;
      const preserved = retained.get(originKey(record))[name];
      const lost = input - preserved;
      if (lost !== 0) throw new Error('Merge planner reconciliation failed');
      counts[name] = { input, preserved, lost };
      for (const field of ['input', 'preserved', 'lost']) totals[name][field] += counts[name][field];
    }
    return { origin: originOf(record), counts };
  });
  const preservedSourceCount = [...retained.values()].filter(counts => counts.sourceSnapshots === 1 && counts.rawSnapshots === 1 && counts.aliases === 1).length;
  const lostSourceCount = records.length - preservedSourceCount;
  if (lostSourceCount !== 0) throw new Error('Merge planner source reconciliation failed');
  return { reconciliation: { totals, bySource }, preservedSourceCount, lostSourceCount };
}

/** Pure review artifact for a future validated adapter; never an apply plan. */
export function planKnowledgeMerge(input) {
  let snapshot;
  try { snapshot = cloneJSON(input); validateSnapshot(snapshot); } catch { invalid(); }
  snapshot.records.sort(compareOrigins);
  const groupMap = new Map();
  const aliases = [];
  for (const record of snapshot.records) {
    const origin = originOf(record);
    const scope = { userId: record.userId, workspaceId: record.workspaceId };
    const identity = identityOf(record);
    const groupKey = hash([PLANNER_VERSION, 'group', scope, identity]);
    const snapshotHash = hash([PLANNER_VERSION, 'record', record]);
    if (!groupMap.has(groupKey)) {
      groupMap.set(groupKey, { groupKey, scope, identity, sources: [], history: [],
        ...Object.fromEntries(COLLECTIONS.map(name => [name, []])), collectionEvents: [], readCompletions: [], manualIntent: 'unknown' });
    }
    const group = groupMap.get(groupKey);
    group.sources.push({ origin, sourceVersion: record.sourceVersion, snapshotHash, snapshot: record });
    group.history.push({ origin, starred: record.facts.starred, archived: record.facts.archived, legacyReadAt: record.facts.legacyReadAt, current: record.facts.current });
    for (const name of COLLECTIONS) for (const value of record.facts[name]) group[name].push({ origin, value });
    aliases.push({ origin, groupKey, sourceVersion: record.sourceVersion, snapshotHash, raw: record.raw });
  }
  const groups = [...groupMap.values()].sort((a, b) => compare(a.groupKey, b.groupKey));
  const aliasIndex = new Map(aliases.map(alias => [originKey(alias.origin), alias]));
  const conflicts = [];
  for (const group of groups) finishGroup(group, aliasIndex, conflicts);
  const reconciliation = reconcile(snapshot.records, groups, aliases);
  return independentOutput({ mode: 'dry_run', applied: false, applyReady: false, plannerVersion: PLANNER_VERSION,
    watermark: { ...snapshot.watermark, verification: 'unverified_adapter_claim' },
    blockers: ['LEGACY_ADAPTER_REQUIRED', 'WATERMARK_VERIFICATION_REQUIRED', 'APPLY_AND_RESUME_NOT_IMPLEMENTED'],
    sourceCount: snapshot.records.length, groupCount: groups.length, groups, aliases, conflicts,
    sourceFingerprint: hash([PLANNER_VERSION, 'snapshot', snapshot]), ...reconciliation });
}

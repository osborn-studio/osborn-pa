// Service-RPC layer (design §3.6 "服务端 RPC 层"). Every function in public and the private schemas,
// regardless of SECURITY DEFINER, must be registered in rpc-registry.json (an unregistered function
// fails the suite). Two independent assertions:
//   rpc:grant:<sig>   as authenticated B: a service-audience function must not be executable (exposed when it is)
//   rpc:<sig>:probe   as service_role with the user parameter = B and every other id = A's object:
//                     refused (error / ok:false) | empty (no A marker) | leak (A marker, or one of A's object ids in a
//                     successful result unless the registry's `echoes` names the key that reflects the request) | mutated
//   rpc:<sig>:control as service_role with B's own ids, only where the registry defines `control` (must succeed without any A marker)
//   rpc:<sig>:session authenticated-audience functions called with B's JWT claims while every user argument
//                     claims A and every id is A's (forged actor): same outcomes as the probe
//   rpc:cross-user-grain  the §3.1 scenario: a B-owned grain pointing at A's article must be refused
// Functions without a user parameter are only grant-checked; their registry entry carries the review note.
import { readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { FUNCTION_INVENTORY_SQL, USER_PARAMS, checkRegistry, userParam } from '../lib/enumerate.mjs';
import { q, snapshotOwner, snapshotDiff } from '../lib/pg.mjs';
import { containsMarker, identifiersOf, markersOf } from '../lib/fixtures.mjs';
import { materialize } from '../lib/template.mjs';

const registryPath = resolve(dirname(fileURLToPath(import.meta.url)), '../rpc-registry.json');

/** Default argument for a parameter, aimed at `who`'s objects (A for the probe, B for the control). */
export function defaultArgument(arg, who) {
  const name = arg.name || '', type = arg.type;
  const w = `$${who}`;
  if (type === 'uuid') {
    if (/^p_(saved|saved_id|saved_url|source_id|id|source)$/.test(name)) return `${w}.saved`;
    if (/^p_(item|item_id|content_item|content_item_id)$/.test(name)) return `${w}.item`;
    if (/^p_(revision|revision_id)$/.test(name)) return `${w}.revision`;
    if (/^p_(job|job_id)$/.test(name)) return `${w}.job`;
    if (/^p_(grant|grant_id|authorization)$/.test(name)) return `${w}.grant`;
    if (/^p_(device|device_id)$/.test(name)) return `${w}.device`;
    if (/^p_(goal|goal_id)$/.test(name)) return `${w}.goal`;
    if (/^p_(task|task_id)$/.test(name)) return `${w}.task`;
    if (/^p_(event|event_id|event_uuid|request|request_id|reservation|reservation_id|review|review_id|permit|intent|operation_id|expected_revision|version|candidate|p_token|token|lease_token)$/.test(name)) return `${w}.request`;
    if (/^p_(workspace|workspace_id)$/.test(name)) return `${w}.workspace`;
    if (/^p_(after|after_id|exclude)$/.test(name)) return null;
    return '$uuid';
  }
  if (type === 'uuid[]') return [`${w}.saved`];
  if (type === 'text') {
    if (/hash/.test(name)) return 'f'.repeat(64);
    if (/^p_(query|text|q)$/.test(name)) return `${w}.needle`;
    if (/^p_action$/.test(name)) return 'get';
    if (/^p_(op|operation)$/.test(name)) return 'list';
    if (/^p_relation$/.test(name)) return 'saved_urls';
    if (/^p_(meter)$/.test(name)) return 'llm_text';
    if (/^p_window$/.test(name)) return 'day';
    if (/^p_(kind)$/.test(name)) return 'clipper';
    if (/^p_(feature)$/.test(name)) return 'knowledge_reader';
    if (/^p_(status|state|outcome)$/.test(name)) return 'read';
    if (/^p_(channel)$/.test(name)) return 'manual';
    if (/^p_(url_norm|url)$/.test(name)) return `${w}.url`;
    if (/^p_(embedding)$/.test(name)) return who === 'A' ? '$vector.alpha' : '$vector.bravo';
    return 'probe'; // free text (labels, notes): never a marker, so an echoed input is not read as a leak
  }
  if (type === 'jsonb' || type === 'json') return { saved_id: `${w}.saved`, item_id: `${w}.item`, revision_id: `${w}.revision`, job_id: `${w}.job`, grant_id: `${w}.grant`, device_id: `${w}.device`, goal_id: `${w}.goal`, task_id: `${w}.task`, request_id: `${w}.request`, event_uuid: '$uuid', id: `${w}.saved` };
  if (/^(integer|bigint|smallint)$/.test(type)) return /^p_(limit|batch_size|lease_seconds|daily_cap|days|attempt_no|cap)$/.test(name) ? 10 : /epoch|version|expected/.test(name) ? 1 : 1;
  if (/^(numeric|real|double precision)$/.test(type)) return 1;
  if (type === 'boolean') return false;
  if (type === 'date') return '$today';
  if (/^timestamp/.test(type)) return new Date().toISOString();
  if (type === 'text[]') return [];
  return null;
}

const literal = (value, type) => {
  if (value === null || value === undefined) return `NULL::${type}`;
  if (type === 'jsonb' || type === 'json') return `${q(JSON.stringify(value))}::${type}`;
  if (type.endsWith('[]')) return `${q(`{${(value || []).map(v => `"${String(v).replaceAll('"', '\\"')}"`).join(',')}}`)}::${type}`;
  if (typeof value === 'number') return `${value}::${type}`;
  if (typeof value === 'boolean') return `${value}::${type}`;
  return `${q(value)}::${type}`;
};

/**
 * Argument list for one call. The acting user is always B. When a function names both an actor and a
 * target user (admin_* RPCs: p_actor + p_user), B is the actor and the probe targets A, so the case is
 * "B tries to administer A", not "an unknown actor is rejected". The control targets B itself.
 */
function buildCall(fn, registryEntry, who, users, overrides = {}, { forgeAs = null } = {}) {
  const names = fn.args.map(a => a.name);
  const actor = names.includes('p_actor') && names.some(n => n !== 'p_actor' && USER_PARAMS.includes(n)) ? 'p_actor' : null;
  const user = actor || userParam(fn);
  const args = fn.args.filter(a => a.mode === 'i' || a.mode === 'b');
  const values = args.map(arg => {
    // Session probe: B's JWT names B, but every user-typed argument claims to be `forgeAs` (A).
    if (forgeAs && USER_PARAMS.includes(arg.name) && arg.type === 'uuid') return literal(users[forgeAs].id, 'uuid');
    if (arg.name === user) return literal(users.B.id, 'uuid');
    if (actor && USER_PARAMS.includes(arg.name) && arg.type === 'uuid') return literal(users[who].id, 'uuid');
    const override = overrides[arg.name];
    const value = override !== undefined ? override : (registryEntry.args?.[arg.name] !== undefined ? registryEntry.args[arg.name] : defaultArgument(arg, who));
    if (/^(content_item|knowledge_content_revision|knowledge_job|knowledge_grain_job|brain_machine_private\.job)$/.test(arg.type)) return null; // row-typed params: not callable generically
    return literal(materialize(value, users), arg.type);
  });
  if (values.includes(null)) return null;
  const call = `${fn.schema}.${fn.name}(${values.join(', ')})`;
  const returnsSet = /^SETOF |^TABLE\(/.test(fn.returns) || fn.returns === 'record';
  return returnsSet ? `SELECT coalesce(jsonb_agg(to_jsonb(r)), '[]') FROM ${call} r` : `SELECT to_jsonb(${call})`;
}

/**
 * 'refused' only for recognized ownership/privilege refusals (SQLSTATE 42501, scope_denied, NOT_FOUND,
 * ACCESS_ADMIN_REQUIRED, no_data_found ...). Everything else — validation failures, constraint
 * violations, timeouts, unknown raises — is 'error': it proves nothing about isolation.
 */
export function refusalKind(text) {
  if (/ACCESS_ADMIN_REQUIRED|scope_denied|_denied\b|forbidden|unauthori[sz]ed|NOT_FOUND|_MISSING\b|permission denied|no_data_found|ERROR:\s+(42501|P0002):/i.test(text)) return 'refused';
  return 'error';
}

/** True when `identifier` appears only under the result key `key` (a reviewed echo of the request, e.g. a "missing" list). */
function echoed(parsed, key, identifier) {
  if (!parsed || typeof parsed !== 'object') return false;
  const without = JSON.stringify({ ...parsed, [key]: undefined }).toLowerCase();
  return !without.includes(identifier);
}

export async function runRpcLayer({ db, tables, A, B, log = () => {}, only = null }) {
  const registry = JSON.parse(await readFile(registryPath, 'utf8'));
  const functions = db.json(`${FUNCTION_INVENTORY_SQL}`) || [];
  const problems = checkRegistry(functions, registry);
  if (problems.length) throw new Error(`rpc-registry.json is out of date:\n  ${problems.join('\n  ')}`);
  const users = { A, B }, markers = markersOf(A), identifiers = identifiersOf(A);
  const results = [];
  let before = snapshotOwner(db, tables, A.id);
  const push = (id, outcome, detail) => { results.push({ id, layer: 'rpc', outcome, detail }); log(`${outcome.padEnd(15)} ${id}  ${detail}`); };
  const asService = statement => db.attempt(`SET ROLE service_role; \\set VERBOSITY verbose\n${statement}`);
  const classifyProbe = (id, attempt, entry = {}) => {
    const after = snapshotOwner(db, tables, A.id);
    const changed = snapshotDiff(before, after); before = after;
    if (changed.length) return push(id, 'mutated', `A's rows changed: ${changed.join(', ')}`);
    // A privilege refusal (42501), an ownership/not-found refusal (scope_denied, NOT_FOUND, ...) or ok:false
    // with such a code is evidence; an input-validation failure (INVALID_*, *_REQUIRED, DISABLED, 42xxx/22xxx)
    // means the generic arguments never reached the authorization logic and is inconclusive.
    if (!attempt.ok) return push(id, refusalKind(attempt.error), attempt.error);
    const marker = containsMarker(attempt.text, markers);
    if (marker) return push(id, 'leak', `result contains A marker "${marker.slice(0, 40)}"`);
    let parsed = null; try { parsed = JSON.parse(attempt.text || 'null'); } catch { /* scalar */ }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.ok === false) {
      const code = `${parsed.code || parsed.error || ''}`;
      return push(id, refusalKind(`ok:false ${code}`), `ok:false ${code}`.trim());
    }
    // A successful result that carries one of A's object ids discloses A's records even without any text marker.
    const identifier = containsMarker(attempt.text, identifiers);
    if (identifier && !(entry.echoes || []).some(key => echoed(parsed, key, identifier))) return push(id, 'leak', `successful result carries A's object id ${identifier.slice(0, 8)}…`);
    return push(id, 'empty', (attempt.text || 'null').slice(0, 120));
  };
  for (const fn of functions) {
    const grantId = `rpc:grant:${fn.signature}`;
    if (only && ![grantId, `rpc:${fn.signature}:probe`, `rpc:${fn.signature}:control`, `rpc:${fn.signature}:session`].some(id => id.includes(only))) continue;
    const entry = registry[fn.signature];
    // Grants: service → neither API role; authenticated → signed-in users only (anon only when the registry
    // records the reviewed exception); internal → no API role unless it is a trigger function (not callable).
    const grants = `authenticated=${fn.authenticated_execute} anon=${fn.anon_execute} service=${fn.service_execute}`;
    const anonLeak = fn.anon_execute && !entry.anon_allowed;
    if (entry.audience === 'service') push(grantId, fn.authenticated_execute || fn.anon_execute ? 'exposed' : 'refused', grants);
    else if (entry.audience === 'authenticated') push(grantId, anonLeak ? 'exposed' : 'empty', `${grants}; by design: ${entry.reviewed || ''}`.trim());
    else push(grantId, (fn.authenticated_execute || anonLeak) && fn.returns !== 'trigger' ? 'exposed' : 'refused', `internal helper; ${grants}`);
    // Authenticated-audience functions are also called with B's real database identity (request.jwt.claims
    // = B, role authenticated) while every user argument claims A and every id is A's: the function must
    // rely on auth.uid(), not on what the caller says about itself.
    if (entry.audience === 'authenticated' && entry.probe !== false) {
      const session = buildCall(fn, entry, 'A', users, entry.probe_args || {}, { forgeAs: 'A' });
      const sessionId = `rpc:${fn.signature}:session`;
      if (!session) push(sessionId, 'skipped', 'row-typed parameter; not callable generically');
      else classifyProbe(sessionId, db.attempt(`\\set VERBOSITY verbose\n${db.as(B.id, 'authenticated', session)}`), entry);
    }
    if (!userParam(fn) || entry.probe === false) continue;
    const probe = buildCall(fn, entry, 'A', users, entry.probe_args || {});
    const probeId = `rpc:${fn.signature}:probe`;
    if (!probe) push(probeId, 'skipped', 'row-typed parameter; not callable generically');
    else classifyProbe(probeId, asService(probe), entry);
    if (entry.control) {
      const control = buildCall(fn, entry, 'B', users, entry.control === true ? {} : entry.control);
      const attempt = asService(control);
      const after = snapshotOwner(db, tables, A.id); const changed = snapshotDiff(before, after); before = after;
      let parsed = null; try { parsed = JSON.parse(attempt.text || 'null'); } catch { /* scalar */ }
      const leaked = attempt.ok ? containsMarker(attempt.text, markers) : null;
      if (changed.length) push(`rpc:${fn.signature}:control`, 'mutated', `control changed A's rows: ${changed.join(', ')}`);
      else if (leaked) push(`rpc:${fn.signature}:control`, 'leak', `B's own call returned A marker "${leaked.slice(0, 40)}"`);
      else if (!attempt.ok || (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.ok === false)) push(`rpc:${fn.signature}:control`, 'control_failed', attempt.ok ? attempt.text.slice(0, 160) : attempt.error);
      else if (entry.control_expect && !String(attempt.text).toLowerCase().includes(materialize(entry.control_expect, users).toLowerCase())) push(`rpc:${fn.signature}:control`, 'control_failed', `no B data in ${attempt.text.slice(0, 120)}`);
      else push(`rpc:${fn.signature}:control`, 'control_ok', attempt.text.slice(0, 120));
    }
  }
  if (!only || ['rpc:cross-user-grain', 'rpc:cross-user-grain:control'].some(id => id.includes(only))) {
    // Only the P0-a4 owner constraint counts as the refusal; any other failure is inconclusive. A same-user
    // insert proves the statement itself is valid.
    const attempt = asService(`INSERT INTO public.grain(user_id,content_item_id,revision_id,ordinal,kind,text) VALUES (${q(B.id)},${q(A.item)},${q(A.revision)},99,'claim','bravo grain pointing at alpha')`);
    const after = snapshotOwner(db, tables, A.id); const changed = snapshotDiff(before, after); before = after;
    if (changed.length) push('rpc:cross-user-grain', 'mutated', changed.join(', '));
    else if (attempt.ok) push('rpc:cross-user-grain', 'leak', 'service_role inserted a B-owned grain that references A\'s article (design §3.1)');
    else push('rpc:cross-user-grain', /xuser_grain_content_item_fk|CROSS_USER_REFERENCE|assert_same_owner/.test(attempt.error) ? 'refused' : 'error', attempt.error);
    const own = asService(`INSERT INTO public.grain(user_id,content_item_id,revision_id,ordinal,kind,text) VALUES (${q(B.id)},${q(B.item)},${q(B.revision)},99,'claim','bravo grain pointing at bravo')`);
    push('rpc:cross-user-grain:control', own.ok ? 'control_ok' : 'control_failed', own.ok ? 'same-owner grain insert accepted' : own.error);
  }
  return results;
}

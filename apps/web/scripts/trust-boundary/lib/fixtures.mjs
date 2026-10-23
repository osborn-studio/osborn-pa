import { todayIso } from './template.mjs';
// Two synthetic users A (the owner) and B, with rows in every owned table. A's rows carry
// markers (titles, URLs, body text, email, token hash) that must never appear in anything B gets.
import { createHash, randomUUID } from 'node:crypto';
import { q, qj, ownedTables } from './pg.mjs';

export const FEATURES = ['knowledge_reader', 'knowledge_capture', 'pa_shell_v3', 'knowledge_source_settings', 'life_completion', 'brain_machine',
  'brain_reading', 'brain_daily_loop', 'brain_daily_automation', 'brain_auto_analysis', 'brain_policy_control', 'brain_jev_grants', 'knowledge_digest',
  'semantic_search', 'workspaces', 'article_quality', 'translate', 'digest'];
export const METERS = ['llm_text', 'embedding', 'brain_analysis'];

const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex');

/** A 1024-dimensional unit vector with the 1 at `index`; A's grain uses index 1, B's index 2. */
export const unitVector = index => `[${Array.from({ length: 1024 }, (_, k) => (k === index ? 1 : 0)).join(',')}]`;
export const EMBEDDING_INDEX = Object.freeze({ alpha: 1, bravo: 2 });

function user(tag) {
  const id = randomUUID(), nonce = randomUUID().slice(0, 8);
  const secret = `${tag}-secret-${nonce}`;
  // `needle` is a search term that only this user's content contains; it is deliberately NOT a marker,
  // so a route that reflects the query string is not mistaken for a leak (the hits carry the markers).
  const needle = `${tag}needle${nonce}`;
  return {
    id, tag, nonce, needle, email: `${tag}-${nonce}@synthetic.test`, password: `pw-${tag}-${nonce}`,
    title: `${secret} title`, url: `https://${tag}-secret.synthetic.test/${nonce}`, body: `${secret} body text about ${tag}secret${nonce} ${needle}. `.repeat(6),
    goalTitle: `${secret} goal`, taskTitle: `${secret} task`, eventTitle: `${secret} event`, journal: `${secret} journal narrative`, workspaceName: `${secret} workspace`,
    stateMarker: `${secret} state`, settingMarker: `${secret} setting`, token: `${tag}${nonce}`.padEnd(43, 'x').slice(0, 43), channelId: `${secret}-telegram`,
    goal: randomUUID(), task: randomUUID(), event: randomUUID(), job: randomUUID(), device: randomUUID(), grant: randomUUID(), request: randomUUID(), workspace: randomUUID(),
    energy: randomUUID(), review: randomUUID(),
    apiToken: randomUUID(), saved: null, item: null, revision: null, canonical: null,
  };
}

const secretOf = u => `${u.tag}-secret-${u.nonce}`;

/** A synthetic user record (same shape seedUsers uses for A and B). */
export const makeUser = tag => user(tag);

/** Strings that identify A's data and must never be visible to B (case-insensitive). `needle` is excluded on purpose. */
export function markersOf(u) {
  // secretOf(u) is the prefix of every seeded text (titles, notes, reasons, names), so any seeded row is detectable.
  return [secretOf(u), u.title, u.url, `${u.tag}secret${u.nonce}`, u.goalTitle, u.taskTitle, u.eventTitle, u.journal, u.workspaceName, u.stateMarker, u.settingMarker, u.email, sha256(u.token), u.channelId, u.canonical]
    .filter(Boolean).map(m => m.toLowerCase());
}

/**
 * A's object identifiers (saved, item, revision, job, grant, device, goal, task, event, workspace, request,
 * canonical). In a SUCCESSFUL result they are a disclosure even without any title or body text (identifier-only
 * payloads such as job status); refusal payloads are excluded because they may legitimately echo the input.
 */
export function identifiersOf(u) {
  return [u.saved, u.item, u.revision, u.job, u.grant, u.device, u.goal, u.task, u.event, u.workspace, u.request, u.canonical, u.apiToken, u.energy, u.review].filter(Boolean).map(m => m.toLowerCase());
}

export function containsMarker(text, markers) {
  const haystack = String(text ?? '').toLowerCase();
  return markers.find(m => haystack.includes(m)) || null;
}

/** Seed A and B. Returns { A, B, skipped: {table: reason} } where skipped lists owned tables without a fixture row. */
export function seedUsers(db) {
  const A = user('alpha'), B = user('bravo');
  db.sql(`INSERT INTO auth.users(id,email) VALUES (${q(A.id)},${q(A.email)}),(${q(B.id)},${q(B.email)});
    UPDATE public.profiles SET role='admin' WHERE id=${q(A.id)};
    INSERT INTO public.knowledge_capture_account(user_id,capture_epoch) VALUES (${q(A.id)},1),(${q(B.id)},1);`);
  for (const u of [A, B]) {
    db.sql(`INSERT INTO public.feature_grant(user_id,feature,granted_by) SELECT ${q(u.id)}, f, ${q(A.id)} FROM unnest(${q(`{${FEATURES.join(',')}}`)}::text[]) f;
      INSERT INTO public.user_spend_limit(user_id,meter,"window",limit_micro_cny) SELECT ${q(u.id)}, m, 'day', 50000000 FROM unnest(${q(`{${METERS.join(',')}}`)}::text[]) m;
      INSERT INTO public.user_spend_ledger(user_id,meter,request_id,attempt_no,reserved_micro_cny,settled_micro_cny,state,window_start,settled_at)
        VALUES (${q(u.id)},'llm_text',${q(u.request)},1,1000,900,'settled',current_date,now());
      INSERT INTO public.goals(id,user_id,title) VALUES (${q(u.goal)},${q(u.id)},${q(u.goalTitle)});
      INSERT INTO public.tasks(id,user_id,title) VALUES (${q(u.task)},${q(u.id)},${q(u.taskTitle)});
      INSERT INTO public.calendar_events(id,user_id,title,date) VALUES (${q(u.event)},${q(u.id)},${q(u.eventTitle)},${q(todayIso())});
      INSERT INTO public.app_state(user_id,key,value) VALUES (${q(u.id)},'project-priority-v2',${qj({ marker: u.stateMarker })});
      INSERT INTO public.journal_entries(user_id,entry_date,narrative) VALUES (${q(u.id)},${q(todayIso())},${q(u.journal)});
      INSERT INTO public.user_settings(user_id,key,value) VALUES (${q(u.id)},'timezone',${qj({ marker: u.settingMarker })});
      INSERT INTO public.api_tokens(id,user_id,name,token_hash,kind,label) VALUES (${q(u.apiToken)},${q(u.id)},'clipper',${q(sha256(u.token))},'clipper','synthetic');
      INSERT INTO public.channel_identities(user_id,channel,external_id) VALUES (${q(u.id)},'telegram',${q(u.channelId)});
      INSERT INTO public.workspace(id,owner_id,name) VALUES (${q(u.workspace)},${q(u.id)},${q(u.workspaceName)});
      INSERT INTO public.energy_entries(id,user_id,date,kind,value,note) VALUES (${q(u.energy)},${q(u.id)},${q(todayIso())},'energy',5,${q(`${secretOf(u)} energy note`)});
      INSERT INTO public.workspace_member(workspace_id,user_id,role) VALUES (${q(u.workspace)},${q(u.id)},'admin');
      INSERT INTO pa_materializer_private.device_grant(token_hash,user_id,device_id,capture_epoch,not_before,expires_at)
        VALUES (${q(sha256(`device-${u.tag}`))},${q(u.id)},${q(u.device)},1,now()-interval '1 hour',now()+interval '30 days');`);
    // A review item that points at the user's article (seeded below once the saved id exists) is added after the import.
    // One article per user through the real legacy import (saved_urls → content_item → revision).
    const saved = randomUUID();
    db.sql(`INSERT INTO public.saved_urls(id,user_id,url,title,content) VALUES (${q(saved)},${q(u.id)},${q(u.url)},${q(u.title)},${q(u.body)})`);
    const fingerprint = db.sql(`SET timezone='UTC'; SELECT encode(sha256(convert_to(to_jsonb(s)::text,'UTF8')),'hex') FROM public.saved_urls s WHERE id=${q(saved)}`);
    const result = db.json(`SET ROLE service_role; SELECT public.knowledge_legacy_import_apply(${q(u.id)},${q(saved)},${q(fingerprint)},${q(u.url)},1)`);
    if (!result?.ok) throw new Error(`fixture import failed for ${u.tag}: ${JSON.stringify(result)}`);
    u.saved = saved;
    u.item = db.sql(`SELECT id FROM public.content_item WHERE saved_url_id=${q(saved)} AND user_id=${q(u.id)}`);
    u.revision = db.sql(`SELECT current_revision_id FROM public.content_item WHERE id=${q(u.item)}`);
    u.canonical = db.sql(`SELECT canonical_id FROM public.content_item WHERE id=${q(u.item)}`);
    // The grain carries an embedding so the vector searches have something to find (and to leak).
    db.sql(`INSERT INTO public.grain(user_id,content_item_id,revision_id,ordinal,kind,text,embedding) VALUES (${q(u.id)},${q(u.item)},${q(u.revision)},1,'claim',${q(`${u.tag}secret${u.nonce} grain claim ${u.needle}`)},${q(unitVector(EMBEDDING_INDEX[u.tag]))}::vector);
      INSERT INTO public.knowledge_reader_state(user_id,item_id,opened_at) VALUES (${q(u.id)},${q(u.item)},now());
      INSERT INTO brain_machine_private.job(id,user_id,saved_id,pins,model,recipe,authorized_at,expires_at,state)
        VALUES (${q(u.job)},${q(u.id)},${q(saved)},${qj({ saved_id: saved, item_id: u.item, revision_id: u.revision, capture_epoch: 1, workspace_id: null })},'deepseek-flash','pa-brain-machine/1',now(),now()+interval '1 day','pending');
      INSERT INTO public.pa_bridge_grant(user_id,grant_id,source_id,policy,processing_grant) VALUES (${q(u.id)},${q(u.grant)},${q(saved)},'{}','{}');
      INSERT INTO public.review_items(id,user_id,lane,source_type,source_id,reason) VALUES (${q(u.review)},${q(u.id)},'knowledge','saved_url',${q(saved)},${q(`${secretOf(u)} review reason`)});`);
  }
  const skipped = seedGeneric(db, [A, B]);
  return { A, B, skipped };
}

const CHECK_VALUES = /ARRAY\[((?:'[^']*'::text(?:,\s*)?)+)\]/;

/** Column metadata used to synthesize rows. */
function tableColumns(db, t) {
  const rel = `"${t.schema}"."${t.table}"`;
  return db.json(`select coalesce(jsonb_agg(c order by c.num), '[]') from (
      select a.attnum as num, a.attname as name, format_type(a.atttypid, a.atttypmod) as type, a.attnotnull as notnull,
      (d.adbin is not null or a.attidentity <> '') as has_default,
        (select pg_get_constraintdef(x.oid) from pg_constraint x where x.conrelid = a.attrelid and x.contype = 'c' and x.conkey = array[a.attnum] limit 1) as "check",
        (select f.confrelid::regclass::text from pg_constraint f where f.conrelid = a.attrelid and f.contype = 'f' and f.conkey = array[a.attnum] limit 1) as ref
      from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where a.attrelid = ${q(rel)}::regclass and a.attnum > 0 and not a.attisdropped and not a.attgenerated <> '') c`);
}

/**
 * INSERT statement for one minimal row owned by `owner` in table `t` (null when the table has no
 * insertable columns). `forgedBy` only changes the synthetic nonce so a forged row never collides
 * with the owner's real fixture row on unique keys.
 */
/** Nullable columns a table's CHECK constraint still requires (exactly one of several): fill them like a NOT NULL column. */
const REQUIRED_NULLABLE = { 'brain_reading_private.policy_operation': ['actor_user'] };

export function genericInsertStatement(db, t, owner, { forgedBy = null } = {}) {
  const rel = `"${t.schema}"."${t.table}"`;
  const u = forgedBy ? { ...owner, nonce: `${forgedBy.nonce}f`, tag: `${owner.tag}forged` } : owner;
  const values = [];
  const required = REQUIRED_NULLABLE[`${t.schema}.${t.table}`] || [];
  for (const c of tableColumns(db, t)) {
    if (c.name === t.owner_column) { values.push([c.name, `${q(owner.id)}::uuid`]); continue; }
    if (!required.includes(c.name) && (!c.notnull || c.has_default)) continue;
    values.push([c.name, syntheticValue(c, u)]);
  }
  if (!values.length) return null;
  return `INSERT INTO ${rel}(${values.map(([n]) => `"${n}"`).join(',')}) VALUES (${values.map(([, v]) => v).join(',')})`;
}

/** Tables whose rows must come from their RPCs: a synthetic row would put the user in an invalid state. */
// public.user_deletion: a row means "this account is being erased" (P6-a) and fences the user everywhere.
// public.brain_enrollment / public.brain_erase_op (P3-d): a row means "a Brain worker holds this tenant" / "an erase op is open".
const NO_GENERIC_ROW = new Set(['public.profiles', 'public.knowledge_read_policy', 'public.knowledge_read_policy_event', 'public.user_deletion',
  'public.brain_enrollment', 'public.brain_erase_op']);

/** For every owned table without a row for the user, insert a minimal synthetic row by column type. */
function seedGeneric(db, users, { skip = () => false } = {}) {
  const skipped = {};
  const tables = ownedTables(db).filter(t => !NO_GENERIC_ROW.has(`${t.schema}.${t.table}`) && !skip(`${t.schema}.${t.table}`));
  for (const name of NO_GENERIC_ROW) if (name !== 'public.profiles') skipped[name] = name === 'public.user_deletion' ? 'deletion record, written only by account_erase_begin'
    : name === 'public.brain_enrollment' ? 'written only by the service_principal.tenant_scope trigger'
    : name === 'public.brain_erase_op' ? 'written only by account_erase_step(brain_cleared)' : 'state table written only through its RPC';
  for (const t of tables) {
    for (const u of users) {
      const has = db.sql(`select count(*) from "${t.schema}"."${t.table}" where "${t.owner_column}" = ${q(u.id)}::uuid`);
      if (has !== '0') continue;
      const statement = genericInsertStatement(db, t, u);
      if (!statement) { skipped[`${t.schema}.${t.table}`] = 'no insertable columns'; continue; }
      const result = db.attempt(statement);
      if (!result.ok) skipped[`${t.schema}.${t.table}`] = result.error;
    }
  }
  return skipped;
}

/** Generic rows for extra users; `skip(name)` leaves a table out (e.g. Brain tables for a PA-only user). */
export const seedGenericFor = (db, users, options) => seedGeneric(db, users, options);

function syntheticValue(column, u) {
  const name = column.name, type = column.type;
  if (type === 'uuid') {
    const byName = { item_id: u.item, content_item_id: u.item, revision_id: u.revision, saved_url_id: u.saved, saved_id: u.saved, goal_id: u.goal, task_id: u.task, knowledge_id: u.saved,
      event_id: u.event, workspace_id: u.workspace, device_id: u.device, grant_id: u.grant, job_id: u.job, request_id: u.request,
      // agent_* tables bind (user_id, token_id) to api_tokens(user_id, id) with a composite FK: the user's own seeded token.
      token_id: u.apiToken };
    if (byName[name]) return `${q(byName[name])}::uuid`;
    if (column.ref === 'auth.users') return `${q(u.id)}::uuid`;
    return `${q(randomUUID())}::uuid`;
  }
  if (column.check) { const m = column.check.match(CHECK_VALUES); if (m) return m[1].split(',')[0].trim().replace(/::text$/, ''); }
  if (/^(text|character varying|citext)/.test(type)) {
    if (column.check && /\^\[0-9a-f\]\{64\}/.test(column.check)) return q(sha256(`${u.tag}-${name}`));
    if (/hash/.test(name)) return q(sha256(`${u.tag}-${name}`));
    if (/^(key|fingerprint|idempotency_key|dedupe_key|scope_key|alias_hash|external_id)$/.test(name)) return q(`${u.tag}-${name}-${u.nonce}`);
    return q(`${u.tag}secret${u.nonce} ${name}`);
  }
  if (/^(integer|bigint|smallint|numeric|real|double precision)/.test(type)) return '1';
  if (type === 'boolean') return 'false';
  if (type === 'jsonb' || type === 'json') return `${qj({ marker: `${u.tag}secret${u.nonce} ${name}` })}`;
  if (type === 'date') return name === 'month' ? "date_trunc('month', current_date)::date" : 'current_date';
  if (/^timestamp/.test(type)) return 'now()';
  if (type === 'text[]') return `${q(`{${u.tag}}`)}::text[]`;
  if (type === 'uuid[]') return `'{}'::uuid[]`;
  if (type === 'bigint[]' || type === 'integer[]') return `'{}'::${type}`;
  if (type === 'vector' || /^vector\(/.test(type)) return `${q(`[${Array(1024).fill(0).join(',')}]`)}::vector`;
  return 'NULL';
}

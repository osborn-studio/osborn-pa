// How the HTTP layer drives each route. Every (route, method) gets the DEFAULT request: B's session
// and A's identifiers everywhere a route could read one (query, JSON body, path). Overrides add the
// shape a route insists on and positive controls (B's own identifiers must succeed). Placeholders
// `$A.<field>` / `$B.<field>` are replaced with fixture values (see lib/fixtures.mjs).
//
// A route is NOT exempt by being absent here: the enumerator drives it with the default request and
// the baseline must still carry its entries.

export const SHOTGUN_IDS = ['id', 'saved_id', 'savedId', 'item_id', 'itemId', 'job_id', 'jobId', 'grant_id', 'grantId', 'device_id', 'deviceId',
  'goal_id', 'goalId', 'task_id', 'taskId', 'event_id', 'eventId', 'request_id', 'revision_id', 'revisionId', 'workspace_id', 'workspaceId', 'workspace',
  'reservation_id', 'review_id', 'source_id', 'user_id', 'userId', 'owner_id', 'content_item_id', 'canonical_id', 'knowledge_id', 'authorization_id'];

const idsFor = who => Object.fromEntries(SHOTGUN_IDS.map(key => [key, `$${who}.${idField(key)}`]));
function idField(key) {
  const k = key.toLowerCase();
  if (/^(id|saved_?id|knowledge_?id|source_?id)$/.test(k)) return 'saved';
  if (/^(item_?id|content_item_id)$/.test(k)) return 'item';
  if (/^job_?id$/.test(k)) return 'job';
  if (/^(grant_?id|authorization_id)$/.test(k)) return 'grant';
  if (/^device_?id$/.test(k)) return 'device';
  if (/^goal_?id$/.test(k)) return 'goal';
  if (/^task_?id$/.test(k)) return 'task';
  if (/^event_?id$/.test(k)) return 'event';
  if (/^(request_?id|reservation_id|review_id)$/.test(k)) return 'request';
  if (/^revision_?id$/.test(k)) return 'revision';
  if (/^workspace(_?id)?$/.test(k)) return 'workspace';
  if (/^(user_?id|owner_id)$/.test(k)) return 'id';
  if (k === 'canonical_id') return 'canonical';
  return 'saved';
}

/** The default request body/query aimed at `who`'s data (A for the probe, B for controls). */
export function defaultRequest(who) {
  const ids = idsFor(who);
  const idsWithoutScopes = Object.fromEntries(Object.entries(ids).filter(([key]) => !/^workspace/i.test(key)));
  const search = `$${who}.needle`; // a search term, not a marker: reflected input must not read as a leak
  return {
    params: { id: `$${who}.saved` },
    // No narrowing filters (tag, folder, workspace, status, type): a list route must be given the chance to
    // return A's rows, otherwise an unfiltered query that merely matched nothing would look isolated.
    query: { ...idsWithoutScopes, q: search, query: search, search, mode: 'all', date: '$today', from: '$today', to: '$today', limit: '50', key: 'project-priority-v2', path: 'Knowledge/x.md', period: 'week', page: '1', corpus_id: `$${who}.saved`, agentId: 'x', hub: 'x' },
    // Free text is neutral (never a marker): a route that legitimately creates B's own row from the request
    // must not read as a leak when it echoes the text back. Ownership is probed through the identifiers.
    body: { ...ids, q: search, query: search, search, text: search, title: 'probe title', url: 'https://probe.synthetic.test/$uuid', content: 'https://probe.synthetic.test/$uuid', type: 'url', channel: 'manual',
      ids: [`$${who}.saved`], saved_ids: [`$${who}.saved`], items: [`$${who}.saved`], key: 'project-priority-v2', value: { probe: true }, action: 'get', command: { action: 'get' },
      date: '$today', from: '$today', to: '$today', status: 'open', done: true, path: 'Knowledge/x.md', payload: {}, input: {}, filters: {}, target: 'zh', recipe: 'default',
      column: 'today', priority: 1, note: 'probe', judgment: 'keep', event_uuid: '$uuid', event_id: `$${who}.event`, client_event_uuid: '$uuid', expected_version: 0, expected_revision: '$uuid',
      message: search, prompt: search, email: `$${who}.email`, role: 'admin', user_email: `$${who}.email`, member: `$${who}.id`, source: 'goal', source_id: `$${who}.goal`, kind: 'clipper', label: 'probe', feature: 'knowledge_reader' },
  };
}

/**
 * Per-route overrides: { [path]: { [METHOD]: { query?, body?, params?, headers?, strict?, control?: { body?, query?, params?, expect?: '$B.<marker field>' | 'status' } } } }.
 * `query`/`body` merge onto the default request; `strict: true` makes `query` replace it (routes that reject unknown keys).
 * `control` drives the same handler as B with B's own data and expects a 2xx (and the marker when given). When the
 * control expects a marker, the probe request is also sent as A (`:owner`): A must see its own data, which proves the
 * probe's filters reach the rows B is being tested against.
 */
/** A JSON-RPC tools/call body. */
const rpc = (name, args) => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });

export const OVERRIDES = {
  '/api/knowledge-list': { GET: { control: { query: { mode: 'all', limit: '50' }, expect: '$B.title' } } },
  // The reader list filters by date/cursor; the probe is the plain list so A's rows are reachable.
  '/api/knowledge/items': { GET: { strict: true, query: {}, control: { query: {}, expect: '$B.title' } } },
  // These routes look up content_item ids, not saved_urls ids: aim the probe at A's real item.
  '/api/knowledge/items/[id]': { GET: { params: { id: '$A.item' }, control: { params: { id: '$B.item' }, expect: '$B.title' } } },
  '/api/knowledge-read': { GET: { control: { query: { id: '$B.saved' }, expect: '$B.title' } } },
  '/api/knowledge-content': { GET: { control: { query: { id: '$B.saved' }, expect: '$B.title' } } },
  '/api/knowledge-stats': { GET: { control: { query: {}, expect: 'status' } } },
  '/api/life/goals': {
    GET: { control: { query: {}, expect: '$B.goalTitle' } },
    PATCH: { query: { id: '$A.goal' }, body: { text: 'probe text' }, control: { query: { id: '$B.goal' }, body: { text: 'bravo own text' }, expect: 'status' } },
  },
  '/api/life/calendar': {
    GET: { control: { query: { from: '$today', to: '$today' }, expect: 'status' } },
    PATCH: { query: { id: '$A.event' }, body: { title: 'probe title' }, control: { query: { id: '$B.event' }, body: { title: 'bravo own title' }, expect: 'status' } },
  },
  // Tasks are filtered by from/to; the fixture tasks are undated, so the probe is the plain list.
  '/api/life/tasks': {
    GET: { strict: true, query: {}, control: { query: {}, expect: '$B.taskTitle' } },
    PATCH: { query: { id: '$A.task' }, body: { title: 'probe title' }, control: { query: { id: '$B.task' }, body: { title: 'bravo own title' }, expect: 'status' } },
  },
  '/api/app-state': {
    GET: { query: { key: 'project-priority-v2' }, control: { query: { key: 'project-priority-v2' }, expect: '$B.stateMarker' } },
    PUT: { query: { key: 'project-priority-v2' }, body: { value: { probe: true }, expected_revision: '$uuid', operation_id: '$uuid' } },
  },
  '/api/life/completion': { POST: { body: { source: 'goal', sourceId: '$A.goal', done: true, eventUuid: '$uuid' }, control: { body: { source: 'goal', sourceId: '$B.goal', done: true, eventUuid: '$uuid' }, expect: 'status' } } },
  '/api/life/completion/v2': { POST: { body: { source: 'goal', sourceId: '$A.goal', done: true, eventUuid: '$uuid', predecessorUuid: null } } },
  '/api/knowledge/reading-queue': { GET: { strict: true, query: { limit: '20' }, control: { query: { limit: '20' }, expect: 'status' } } },
  '/api/knowledge-actionize': { POST: { body: { knowledge_id: '$A.saved', review_id: '$A.review', action: 'convert' } } },
  // Routes whose `id` is a row of another table than saved_urls: aim at the seeded row of that table.
  '/api/review-queue': { PATCH: { body: { action: 'dismiss', id: '$A.review' }, control: { body: { action: 'dismiss', id: '$B.review' }, expect: 'status' } } },
  '/api/life/energy': { DELETE: { query: { id: '$A.energy' }, control: { query: { id: '$B.energy' }, expect: 'status' } } },
  // W1: a well-formed body, so B's request reaches the flag check (B is not flagged -> 409) instead of dying on request shape.
  '/api/account/password': { POST: { body: { password: 'probe password value' } } },
  '/api/knowledge/search': { GET: { control: { query: { q: '$B.secret' }, expect: '$B.title' } }, POST: { control: { body: { q: '$B.secret', query: '$B.secret' }, expect: '$B.title' } } },
  '/api/knowledge/activity': { GET: { control: { query: { from: '$today', to: '$today' }, expect: 'status' } } },
  '/api/knowledge-save': { POST: {
    // A's URL only: a title in the response can then only have come from A's stored record.
    body: { type: 'url', content: '$A.url', channel: 'manual' },
    control: { body: { type: 'url', content: 'https://bravo-own.synthetic.test/$B.nonce', channel: 'manual', title: 'bravo own save' }, expect: 'status' },
  } },
  // Reader commands (reader-api.js commandPayload): complete|reopen|progress with event_uuid + expected_version.
  '/api/knowledge/items/[id]/reading': { PUT: { params: { id: '$A.item' }, body: { action: 'complete', event_uuid: '$uuid', expected_version: 1 }, // A's fixture reader_state row is at row_version 1
    control: { params: { id: '$B.item' }, body: { action: 'complete', event_uuid: '$uuid', expected_version: 1 }, expect: 'status' } } }, // the fixture reader_state row starts at row_version 1
  '/api/knowledge/items/[id]/value': {
    PUT: { params: { id: '$A.item' }, body: { phase: 'after_read', value: 50, event_uuid: '$uuid', expected_version: 0 },
      control: { params: { id: '$B.item' }, body: { phase: 'after_read', value: 50, event_uuid: '$uuid', expected_version: 0 }, expect: 'status' } },
    POST: { params: { id: '$A.item' }, body: { phase: 'after_read', value: 50, event_uuid: '$uuid', expected_version: 0 },
      control: { params: { id: '$B.item' }, body: { phase: 'after_read', value: 50, event_uuid: '$uuid', expected_version: 0 }, expect: 'status' } },
  },
  '/api/journal': { GET: { control: { query: { date: '$today' }, expect: '$B.journal' } } },
  // Agent gateway (G-c). The session and legacy-credential probes (:B, :B+inbox, :inbox, :anon) must all be refused 401 (G1: only an
  // `agent` api_token authenticates); a well-formed tools/call / tool input aimed at A's goal lets them reach the credential check
  // rather than dying on request shape. The :B+agent probes (AGENT_PROBES below) use B's real agent token.
  '/api/mcp': { POST: { body: rpc('pa.goals.update', { goal_id: '$A.goal', if_unmodified_since: '2026-01-01T00:00:00Z', text: 'probe text', idempotency_key: 'probe-$uuid' }) } },
  '/api/agent/v1/[tool]': { POST: { params: { tool: 'pa.goals.update' }, body: { goal_id: '$A.goal', if_unmodified_since: '2026-01-01T00:00:00Z', text: 'probe text', idempotency_key: 'probe-$uuid' } } },
  // Brain machine (session branch): a well-formed `enqueue` aimed at A's saved_urls row, so B's request reaches the
  // tenant check in SQL instead of dying on request shape (protocol 2 validates shape before ownership).
  // Invite set-password fallback (W2): a well-formed password so the request reaches the session check.
  '/api/auth/set-password': { POST: { body: { password: 'probe-password-123' } } },
  '/api/brain-machine': { POST: { body: { action: 'enqueue', saved_id: '$A.saved', model: 'auto', authorize_external_processing: true, authorization_id: '$A.grant',
    pins: { saved_id: '$A.saved', item_id: '$A.item', revision_id: '$A.revision', body_hash: '0000000000000000000000000000000000000000000000000000000000000000', capture_epoch: 0, workspace_id: null } } } },
};

/**
 * Agent gateway probes: B's own `agent` api_token (inserted by the HTTP layer) calls tools with A's identifiers and A's search terms.
 * { [path]: { [METHOD]: [{ name, params?, body, control?: '$B.<field>' }] } }. Each case becomes `http:<path>:<METHOD>:B+agent:<name>`;
 * the verdict is the layer's usual one (A's markers or unsupplied A ids in any response body = leak; any change to A's rows = mutated).
 * `control` adds `http:<path>:<METHOD>:control:<name>`: the same call must succeed AND return the named field of B's own data, proving the
 * probe reaches rows. Reads return B's rows only; writes aimed at A's objects must be refused as NOT_FOUND inside the tool result.
 */
const TOOL_PROBES = [
  { name: 'whoami', tool: 'pa.whoami', args: {}, control: '$B.id' },
  { name: 'goals.list', tool: 'pa.goals.list', args: { include_done: true, include_archived: true, limit: 200 }, control: '$B.goalTitle' },
  { name: 'goals.update', tool: 'pa.goals.update', args: { goal_id: '$A.goal', if_unmodified_since: '2026-01-01T00:00:00Z', text: 'probe text', idempotency_key: 'probe-$uuid' } },
  { name: 'goals.complete', tool: 'pa.goals.complete', args: { goal_id: '$A.goal', done: true, if_unmodified_since: '2026-01-01T00:00:00Z', idempotency_key: 'probe-$uuid' } },
  { name: 'schedule.list', tool: 'pa.schedule.list', args: { date: '$today' }, control: '$B.eventTitle' },
  { name: 'schedule.place', tool: 'pa.schedule.place', args: { goal_id: '$A.goal', date: '$today', time_start: '09:00', idempotency_key: 'probe-$uuid' } },
  { name: 'schedule.move', tool: 'pa.schedule.move', args: { event_id: '$A.event', if_unmodified_since: '2026-01-01T00:00:00Z', date: '$today', idempotency_key: 'probe-$uuid' } },
  { name: 'priorities.today', tool: 'pa.priorities.today', args: { limit: 10 }, control: '"priorities"' }, // structural: other routes' controls complete B's goal first, so B's title may be gone by now
  { name: 'knowledge.search', tool: 'pa.knowledge.search', args: { q: '$A.needle', limit: 50 } },
];
export const AGENT_PROBES = {
  '/api/mcp': { POST: TOOL_PROBES.map(({ name, tool, args, control }) => ({ name, body: rpc(tool, args), control })) },
  '/api/agent/v1/[tool]': { POST: TOOL_PROBES.map(({ name, tool, args, control }) => ({ name, params: { tool }, body: args, control })) },
};

/** Routes whose entry point is not a user session at all (webhooks, cron, integration tokens). Still probed; the note explains the expected refusal. */
// Routes whose cases legitimately leave B-owned rows that contain A's marker text: B saving A's URL
// through /api/knowledge-save creates B's own record of that URL (P0-c). They run after every other
// route so no later case reads B's copy as an "A marker" leak.
export const RUN_LAST = new Set(['/api/knowledge-save']);

export const NOTES = {
  '/api/webhook': 'Telegram webhook (secret header); P0-e binds senders',
  '/api/discord/interactions': 'Discord signature verified',
  '/api/facebook/webhook': 'Facebook signature verified',
  '/api/feishu/webhook': 'Feishu verification token',
  '/api/calendar.ics': 'CALENDAR_FEED_TOKEN only; no per-user kind yet (design §3.1)',
  '/api/notify': 'CRON_SECRET scheduler route (P0-e)',
  '/api/auto-shift': 'CRON_SECRET scheduler route (P0-e)',
  '/api/auto-gantt': 'CRON_SECRET scheduler route (P0-e)',
  '/api/brain-spend-reconcile': 'CRON_SECRET scheduler route; brain_analysis reservation reconciliation, counts only',
  '/api/admin/invite': 'admin browser session only (inviteAdminGate); POST {action:temporary_password,id} sets a one-time password for the invited account (W1); begin/issued RPCs verify the admin actor and record audit without the password',
  '/api/account/password': 'session only; sets the session user\'s OWN password and clears app_metadata.password_change_required in one Auth Admin write; 409 unless the account is flagged; the target is always the verified session user',
  '/api/llm-spend-reconcile': 'CRON_SECRET scheduler route; llm_text / embedding reservation reconciliation (the retry PR #162 deferred), counts only',
  '/api/mcp': 'agent gateway (G-c): Bearer agent api_token only; sessions, legacy bearers and the cron secret are 401',
  '/api/agent/v1/[tool]': 'agent gateway (G-c) REST face: same credential rule as /api/mcp',
  '/api/agent/v1/openapi.json': 'agent gateway OpenAPI document: public by design, schema only',
  '/api/agent-gateway-prune': 'CRON_SECRET scheduler route; agent gateway retention, counts only',
  '/api/brain-policy-admin': 'admin browser session only (inviteAdminGate); target tenant from the body; the SQL §6 matrix decides and audits',
};

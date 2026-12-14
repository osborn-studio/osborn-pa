// k6 load test for the OSBORN PA Agent Gateway (agent gateway spec §8.5 step 1, the G-c acceptance gate).
// Target: /api/mcp (tools/call) on the STAGING deployment (own Supabase project + Vercel preview). Never point it at production.
//
//   k6 run -e BASE_URL=https://<preview>.vercel.app -e TOKENS_FILE=tokens.json -e STORM_TOKENS_FILE=storm-tokens.json \
//          -e RUN_ID=<unique per run> [-e LEVELS=10,20,40,80,160,200,320,640] [-e LEVEL_SECONDS=180] [-e SUMMARY_OUT=summary.json] apps/web/scripts/load/agent-gateway.k6.js
//
// Inputs (see README.md): TOKENS_FILE = JSON array of { "token": "<agent token>" }, one per synthetic user, at least max(LEVELS) entries,
// each user with the four scopes and the life_completion / knowledge_reader / knowledge_capture grants; STORM_TOKENS_FILE = a separate
// JSON array (>= STORM_USERS entries) of users used only by the retry storm so its 20-call burst never shares a write quota with the mix.
//
// Model (spec §8.5): an OPEN model (ramping-arrival-rate), so a slow server cannot slow the offered load down. Per user, in quota:
//   reads   1.0 call/s    goals.list : schedule.list : priorities.today : knowledge.search = 4:2:2:2     (60/min < 120/min)
//   writes  0.4 call/s    goals.create : schedule.place : knowledge.save rotating, every call a fresh idempotency_key (24/min < 30/min)
//   storm   20 concurrent calls with ONE idempotency_key per storm user per minute (20 < 30): exactly one goal may result.
// Staircase: N users per level, 3 minutes per level (LEVEL_SECONDS), N doubling from 10 to saturation, always including 200.
// Within a level the first RAMP_SECONDS are a ramp and are tagged n=ramp; the rest is steady state, tagged n=<N>, and only that is judged.
//
// Metrics:
//   agent_ok_latency  Trend  latency of SUCCESSFUL calls only (tags: n, op=read|write)
//   agent_ok / agent_failed / agent_rate_limited  Counters (RATE_LIMITED is counted apart and is never a "success"); agent_storm_ok for the storm
//   agent_isolation_violations  a goals.list response naming a goal of another synthetic user
//   agent_idempotency_violations  a storm that produced more than one goal id
//   agent_storm_unresolved       a storm with no confirmed goal id even after same-key retries
// Pass criteria (N = 200, steady state): success >= 99.5% of the offered rate, RATE_LIMITED == 0, read p95 < 800 ms, write p95 < 1500 ms,
// zero isolation and zero idempotency violations. The report also records N_sat and the first saturating component (README step 5).
import http from 'k6/http';
import { StormEvidence } from './storm-evidence.js';
import exec from 'k6/execution';
import { Counter, Trend } from 'k6/metrics';
import { SharedArray } from 'k6/data';
import { check, sleep } from 'k6';

const BASE_URL = (__ENV.BASE_URL || '').replace(/\/$/, '');
const LEVELS = (__ENV.LEVELS || '10,20,40,80,160,200,320,640').split(',').map(value => parseInt(value, 10)).filter(value => value > 0);
const LEVEL_SECONDS = parseInt(__ENV.LEVEL_SECONDS || '180', 10);
const RAMP_SECONDS = parseInt(__ENV.RAMP_SECONDS || '10', 10);
const STORM_USERS = parseInt(__ENV.STORM_USERS || '10', 10);
const READ_RATE_PER_USER = 1.0; // calls per second, spec §8.5
const WRITE_RATE_PER_USER = 0.4;
// RUN_ID is required: k6 evaluates this init code once per VU and again for setup(), so a generated default would differ between them and
// silently disable the isolation check (goals created in setup would carry another prefix than the one the VUs look for).
const RUN_ID = __ENV.RUN_ID || '';
const SUMMARY_OUT = __ENV.SUMMARY_OUT || 'agent-gateway-summary.json';
const VU_SECONDS = Number(__ENV.VU_SECONDS || 4);
if (!Number.isFinite(VU_SECONDS) || VU_SECONDS < 1) throw new Error('VU_SECONDS must be at least one');
const MAX_LEVEL = Math.max.apply(null, LEVELS);
const PASS_LEVEL = 200;
const READ_MIX = ['pa.goals.list', 'pa.goals.list', 'pa.goals.list', 'pa.goals.list', 'pa.schedule.list', 'pa.schedule.list', 'pa.priorities.today', 'pa.priorities.today', 'pa.knowledge.search', 'pa.knowledge.search'];
const WRITE_MIX = ['pa.goals.create', 'pa.schedule.place', 'pa.knowledge.save'];

const tokens = new SharedArray('tokens', () => (__ENV.TOKENS_FILE ? JSON.parse(open(__ENV.TOKENS_FILE)).map(entry => entry.token) : []));
const stormTokens = new SharedArray('storm-tokens', () => (__ENV.STORM_TOKENS_FILE ? JSON.parse(open(__ENV.STORM_TOKENS_FILE)).map(entry => entry.token) : []));

export const okLatency = new Trend('agent_ok_latency', true);
export const okCount = new Counter('agent_ok');
export const failedCount = new Counter('agent_failed');
export const rateLimitedCount = new Counter('agent_rate_limited');
export const stormOkCount = new Counter('agent_storm_ok'); // storm successes are kept out of agent_ok so they do not inflate the offered-rate comparison
export const isolationViolations = new Counter('agent_isolation_violations');
export const unresolvedStorms = new Counter('agent_storm_unresolved');
export const idempotencyViolations = new Counter('agent_idempotency_violations');

// ── schedule: which level is running at a given moment of the test ──────────────────────────────────────────────────────
export function levelPlan() {
  return LEVELS.map((n, index) => ({ n, start: index * LEVEL_SECONDS, end: (index + 1) * LEVEL_SECONDS }));
}
/** { n, steady } for `elapsedSeconds` since the start of the test; n is 0 after the last level. */
export function levelAt(elapsedSeconds) {
  const index = Math.floor(elapsedSeconds / LEVEL_SECONDS);
  if (index < 0 || index >= LEVELS.length) return { n: 0, steady: false };
  return { n: LEVELS[index], steady: elapsedSeconds - index * LEVEL_SECONDS >= RAMP_SECONDS };
}
const nowLevel = () => levelAt((Date.now() - exec.scenario.startTime) / 1000);
const nTag = level => (level.steady ? String(level.n) : 'ramp');

/** Arrival-rate stages: ramp RAMP_SECONDS to the level's rate, hold for the rest of the level. */
export function stagesFor(perUserRate) {
  const stages = [];
  LEVELS.forEach(n => {
    stages.push({ target: Math.max(1, Math.round(n * perUserRate)), duration: `${RAMP_SECONDS}s` });
    stages.push({ target: Math.max(1, Math.round(n * perUserRate)), duration: `${LEVEL_SECONDS - RAMP_SECONDS}s` });
  });
  return stages;
}

const totalSeconds = LEVELS.length * LEVEL_SECONDS;
const peakRate = Math.ceil(MAX_LEVEL * (READ_RATE_PER_USER + WRITE_RATE_PER_USER));
const offeredAt = n => n * (READ_RATE_PER_USER + WRITE_RATE_PER_USER) * (LEVEL_SECONDS - RAMP_SECONDS);
const thresholds = {
  // The judged level (spec §8.5 pass criteria): successful calls >= 99.5% of the offered calls; failures other than RATE_LIMITED stay
  // under 0.5% (agent_failed); RATE_LIMITED is 0 because every scenario is inside the quotas.
  [`agent_ok{n:${PASS_LEVEL}}`]: [`count>=${Math.floor(offeredAt(PASS_LEVEL) * 0.995)}`],
  [`agent_failed{n:${PASS_LEVEL}}`]: [`count<${Math.max(1, Math.floor(offeredAt(PASS_LEVEL) * 0.005))}`],
  [`agent_rate_limited{n:${PASS_LEVEL}}`]: ['count==0'],
  [`agent_ok_latency{n:${PASS_LEVEL},op:read}`]: ['p(95)<800'],
  [`agent_ok_latency{n:${PASS_LEVEL},op:write}`]: ['p(95)<1500'],
  agent_isolation_violations: ['count==0'],
  agent_idempotency_violations: ['count==0'],
  agent_storm_unresolved: ['count==0'],
  dropped_iterations: ['count==0'],
};
// k6 only keeps per-tag sub-metrics that a threshold names: declare an always-true one per level so handleSummary can tabulate every level.
LEVELS.forEach(n => {
  thresholds[`agent_ok{n:${n}}`] = thresholds[`agent_ok{n:${n}}`] || ['count>=0'];
  thresholds[`agent_failed{n:${n}}`] = thresholds[`agent_failed{n:${n}}`] || ['count>=0'];
  thresholds[`agent_rate_limited{n:${n}}`] = thresholds[`agent_rate_limited{n:${n}}`] || ['count>=0'];
  thresholds[`agent_ok_latency{n:${n},op:read}`] = thresholds[`agent_ok_latency{n:${n},op:read}`] || ['max>=0'];
  thresholds[`agent_ok_latency{n:${n},op:write}`] = thresholds[`agent_ok_latency{n:${n},op:write}`] || ['max>=0'];
});

export const options = {
  setupTimeout: '15m',
  scenarios: {
    reads: {
      executor: 'ramping-arrival-rate', exec: 'readMix', startRate: 1, timeUnit: '1s', stages: stagesFor(READ_RATE_PER_USER),
      preAllocatedVUs: Math.ceil(MAX_LEVEL * READ_RATE_PER_USER) + 20, maxVUs: Math.ceil(MAX_LEVEL * READ_RATE_PER_USER * VU_SECONDS) + 40,
    },
    writes: {
      executor: 'ramping-arrival-rate', exec: 'writeMix', startRate: 1, timeUnit: '1s', stages: stagesFor(WRITE_RATE_PER_USER),
      preAllocatedVUs: Math.ceil(MAX_LEVEL * WRITE_RATE_PER_USER) + 20, maxVUs: Math.ceil(MAX_LEVEL * WRITE_RATE_PER_USER * VU_SECONDS) + 40,
    },
    storm: {
      executor: 'per-vu-iterations', exec: 'retryStorm', vus: STORM_USERS, iterations: Math.max(1, Math.floor(totalSeconds / 60)), maxDuration: `${totalSeconds + 120}s`,
    },
  },
  thresholds,
  batchPerHost: 25,
  noConnectionReuse: false,
  summaryTrendStats: ['min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

// ── calls ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
function headers(token) {
  return { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}`, 'MCP-Protocol-Version': '2025-06-18' };
}
let rpcId = 0;
function callBody(name, args) {
  rpcId += 1;
  return JSON.stringify({ jsonrpc: '2.0', id: rpcId, method: 'tools/call', params: { name, arguments: args } });
}
function post(token, name, args) {
  return http.post(`${BASE_URL}/api/mcp`, callBody(name, args), { headers: headers(token), tags: { tool: name }, timeout: '30s' });
}

/** { ok, code, result } from a tools/call response. A transport failure has code HTTP_<status>. */
export function interpret(response) {
  if (response.status !== 200) return { ok: false, code: `HTTP_${response.status}`, result: null };
  let body;
  try { body = response.json(); } catch (error) { return { ok: false, code: 'BAD_JSON', result: null }; }
  if (body && body.error) return { ok: false, code: `RPC_${body.error.code}`, result: null };
  const result = body && body.result;
  if (!result) return { ok: false, code: 'NO_RESULT', result: null };
  if (result.isError) {
    let code = 'TOOL_ERROR';
    try { code = JSON.parse(result.content[0].text).code || code; } catch (error) { /* keep default */ }
    return { ok: false, code, result: null };
  }
  return { ok: true, code: null, result: result.structuredContent };
}

function record(response, op, level, outcome) {
  const tags = { n: nTag(level), op };
  if (outcome.ok) {
    okCount.add(1, tags);
    okLatency.add(response.timings.duration, tags);
  } else if (outcome.code === 'RATE_LIMITED') {
    rateLimitedCount.add(1, { n: tags.n, op, code: outcome.code });
  } else {
    failedCount.add(1, { n: tags.n, op, code: outcome.code });
  }
}

// ── per-user data created once in setup ────────────────────────────────────────────────────────────────────────────────
export function setup() {
  if (!BASE_URL) throw new Error('BASE_URL is required (the STAGING origin)');
  if (!/^[A-Za-z0-9-]{4,40}$/.test(RUN_ID)) throw new Error('RUN_ID is required (4-40 letters, digits or dashes), e.g. -e RUN_ID=$(date +%Y%m%d-%H%M)');
  if (tokens.length < MAX_LEVEL) throw new Error(`TOKENS_FILE needs at least ${MAX_LEVEL} tokens (one per user at the top level); found ${tokens.length}`);
  if (stormTokens.length < STORM_USERS) throw new Error(`STORM_TOKENS_FILE needs at least ${STORM_USERS} tokens; found ${stormTokens.length}`);
  const goalIds = [];
  for (let start = 0; start < MAX_LEVEL; start += 20) {
    const slice = [];
    for (let index = start; index < Math.min(MAX_LEVEL, start + 20); index += 1) {
      slice.push(['POST', `${BASE_URL}/api/mcp`, callBody('pa.goals.create', { text: goalText(index), idempotency_key: `${RUN_ID}-setup-${index}` }), { headers: headers(tokens[index]) }]);
    }
    http.batch(slice).forEach((response, offset) => {
      const outcome = interpret(response);
      if (!outcome.ok) throw new Error(`setup: user ${start + offset} could not create a goal (${outcome.code}); check grants, scopes and expiry`);
      goalIds[start + offset] = outcome.result.goal ? outcome.result.goal.id : outcome.result.id;
    });
    sleep(1);
  }
  return { goalIds };
}
const goalText = index => `k6u-${RUN_ID}-${index} goal`;
const userTag = index => `k6u-${RUN_ID}-${index}`;
const TAG_PATTERN = new RegExp(`k6u-${RUN_ID}-(\\d+)`, 'g');

function pickUser() {
  const level = nowLevel();
  const n = level.n || MAX_LEVEL;
  return { level, index: exec.scenario.iterationInTest % n };
}

export function readMix(data) {
  const { level, index } = pickUser();
  const tool = READ_MIX[(exec.scenario.iterationInTest + Math.floor(exec.scenario.iterationInTest / (level.n || MAX_LEVEL))) % READ_MIX.length];
  const args = tool === 'pa.schedule.list' ? { date: new Date().toISOString().slice(0, 10) }
    : tool === 'pa.knowledge.search' ? { q: 'k6 load', limit: 10 } : tool === 'pa.priorities.today' ? {} : { limit: 100 };
  const response = post(tokens[index], tool, args);
  const outcome = interpret(response);
  record(response, 'read', level, outcome);
  if (outcome.ok && tool === 'pa.goals.list') {
    // Isolation: every synthetic goal named in this user's list must be this user's.
    const text = response.body;
    let match;
    TAG_PATTERN.lastIndex = 0;
    while ((match = TAG_PATTERN.exec(text)) !== null) {
      if (parseInt(match[1], 10) !== index) { isolationViolations.add(1); break; }
    }
  }
}

export function writeMix(data) {
  const { level, index } = pickUser();
  const iteration = exec.scenario.iterationInTest;
  const tool = WRITE_MIX[(iteration + Math.floor(iteration / (level.n || MAX_LEVEL))) % WRITE_MIX.length];
  const key = `${RUN_ID}-w-${iteration}-${exec.vu.idInTest}`;
  let args;
  if (tool === 'pa.goals.create') args = { text: `${goalText(index)} ${iteration}`, idempotency_key: key };
  else if (tool === 'pa.schedule.place') args = { goal_id: data.goalIds[index], date: new Date(Date.now() + 86400000).toISOString().slice(0, 10), time_start: '09:00', idempotency_key: key };
  else args = { type: 'text', content: `${userTag(index)} load-test note ${iteration}`, title: `k6 ${iteration}`, idempotency_key: key };
  const response = post(tokens[index], tool, args);
  record(response, 'write', level, interpret(response));
}

/**
 * A timeout does not establish whether a write committed. Retry only the original key and payload,
 * at most five calls for the whole batch (25 writes/min total). Missing evidence still fails the gate.
 */
let stormSlot;
export function retryStorm() {
  // Global VU ids interleave three scenarios. The first ten storm iterations each own one
  // token and keep it across iterations (the 60s wait separates successive batches).
  if (stormSlot === undefined) stormSlot = exec.scenario.iterationInTest % STORM_USERS;
  const token = stormTokens[stormSlot];
  const started = Date.now();
  const key = `${RUN_ID}-storm-${exec.vu.idInTest}-${exec.vu.iterationInScenario}`;
  const args = { text: `k6u-${RUN_ID}-storm ${key}`, idempotency_key: key };
  const requests = [];
  const tool = 'pa.goals.create';
  const url = `${BASE_URL}/api/mcp`;
  const options = { headers: headers(token), tags: { tool }, timeout: '30s' };
  for (let call = 0; call < 20; call += 1) requests.push(['POST', url, callBody(tool, args), options]);
  const level = nowLevel();
  const tags = { n: nTag(level), op: 'storm' };
  const state = new StormEvidence();
  const absorb = response => {
    const outcome = interpret(response);
    const code = state.observe(outcome);
    if (!code) stormOkCount.add(1, { n: tags.n });
    else if (code === 'RATE_LIMITED') rateLimitedCount.add(1, { ...tags, code });
    else if (code !== 'IDEMPOTENCY_PENDING') failedCount.add(1, { ...tags, code });
  };
  http.batch(requests).forEach(absorb);
  for (let attempt = 0; state.shouldRetry(attempt); attempt += 1) {
    sleep(0.5);
    absorb(http.post(url, callBody(tool, args), options));
  }
  if (state.ids.size > 1) idempotencyViolations.add(1, tags);
  if (!state.ids.size) unresolvedStorms.add(1, tags);
  check(state.ids.size, { 'storm: exactly one goal for one idempotency_key': value => value === 1 });
  const wait = 60 - (Date.now() - started) / 1000;
  if (wait > 0) sleep(wait);
}

// ── report ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
function metricValue(data, name, field) {
  const metric = data.metrics[name];
  return metric && metric.values && metric.values[field] !== undefined ? metric.values[field] : null;
}
export function handleSummary(data) {
  const levels = LEVELS.map(n => {
    const offered = offeredAt(n);
    const ok = metricValue(data, `agent_ok{n:${n}}`, 'count') || 0;
    return {
      n,
      offered_calls: Math.round(offered),
      ok,
      success_vs_offered: offered > 0 ? Math.round((ok / offered) * 10000) / 10000 : null,
      failed: metricValue(data, `agent_failed{n:${n}}`, 'count') || 0,
      rate_limited: metricValue(data, `agent_rate_limited{n:${n}}`, 'count') || 0,
      read_ms: { p50: metricValue(data, `agent_ok_latency{n:${n},op:read}`, 'med'), p95: metricValue(data, `agent_ok_latency{n:${n},op:read}`, 'p(95)'), p99: metricValue(data, `agent_ok_latency{n:${n},op:read}`, 'p(99)') },
      write_ms: { p50: metricValue(data, `agent_ok_latency{n:${n},op:write}`, 'med'), p95: metricValue(data, `agent_ok_latency{n:${n},op:write}`, 'p(95)'), p99: metricValue(data, `agent_ok_latency{n:${n},op:write}`, 'p(99)') },
    };
  });
  const report = {
    run_id: RUN_ID, base_url: BASE_URL, levels, level_seconds: LEVEL_SECONDS, ramp_seconds: RAMP_SECONDS,
    isolation_violations: metricValue(data, 'agent_isolation_violations', 'count') || 0,
    idempotency_violations: metricValue(data, 'agent_idempotency_violations', 'count') || 0,
    unresolved_storms: metricValue(data, 'agent_storm_unresolved', 'count') || 0,
    dropped_iterations: metricValue(data, 'dropped_iterations', 'count') || 0,
    storm_ok: metricValue(data, 'agent_storm_ok', 'count') || 0,
  };
  const lines = ['n | offered | ok | ok/offered | failed | rate_limited | read p95 | write p95'].concat(levels.map(level => [level.n, level.offered_calls, level.ok, level.success_vs_offered, level.failed, level.rate_limited,
    level.read_ms.p95 === null ? '-' : Math.round(level.read_ms.p95), level.write_ms.p95 === null ? '-' : Math.round(level.write_ms.p95)].join(' | ')));
  return { stdout: `${lines.join('\n')}\nisolation=${report.isolation_violations} idempotency=${report.idempotency_violations} unresolved=${report.unresolved_storms} dropped=${report.dropped_iterations}\n`, [SUMMARY_OUT]: JSON.stringify(report, null, 2) };
}

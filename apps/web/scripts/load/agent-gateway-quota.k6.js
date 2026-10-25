// k6 quota test for the OSBORN PA Agent Gateway (agent gateway spec §8.5 step 1, "the quota test"; §4.3 constants).
// Run it on STAGING with the PRODUCTION quota constants (no multiplier): it proves RATE_LIMITED appears exactly where §4.3 says it must.
//
//   k6 run -e BASE_URL=https://<preview>.vercel.app -e RUN_ID=<unique per run> -e QUOTA_FILE=quota-users.json [-e QUOTA_SEARCH_DAY=1] apps/web/scripts/load/agent-gateway-quota.k6.js
//
// QUOTA_FILE: JSON array. Entry 0 = user U1 with TWO agent tokens ({ "token": "...", "token2": "..." }); entry 1 = another user ({ "token": "..." })
// used as the unaffected control. All tokens need the four scopes and the life_completion / knowledge_reader / knowledge_capture grants. The users
// must have no other traffic while this runs: the quotas are per user (fixed windows aligned to the UTC minute / UTC day), so a stray call would
// change an exact count. The script keeps each burst inside one UTC minute and retries a minute whose window it could not guarantee.
//
// Checks (every failed check increments quota_violations; the threshold is 0):
//   1. read class (120/min): 130 pa.whoami calls in one window -> exactly 120 succeed, 10 are RATE_LIMITED with 1 <= retry_after_s <= 60
//   2. per user, not per token: the SAME user's second token is RATE_LIMITED in that window; the other user is not
//   3. write class (30/min): 35 pa.goals.create (fresh idempotency_key each) in one window -> exactly 30 succeed, 5 RATE_LIMITED
//   4. the window rolls: after the next UTC minute starts, a read succeeds again
//   5. (QUOTA_SEARCH_DAY=1, ~20 minutes, needs > 25 minutes before UTC midnight) search class (2000/day): 2000 pa.knowledge.search succeed, the 2001st
//      is RATE_LIMITED with retry_after_s up to 86400
import http from 'k6/http';
import { Counter } from 'k6/metrics';
import { check, sleep } from 'k6';

const BASE_URL = (__ENV.BASE_URL || '').replace(/\/$/, '');
const RUN_ID = __ENV.RUN_ID || ''; // required (checked in the iteration): init code runs per VU, a generated default would differ between contexts
const users = __ENV.QUOTA_FILE ? JSON.parse(open(__ENV.QUOTA_FILE)) : [];
export const quotaViolations = new Counter('quota_violations');

export const options = {
  scenarios: { quota: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: '45m' } },
  thresholds: { quota_violations: ['count==0'] },
  batchPerHost: 50,
};

const headers = token => ({ 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${token}`, 'MCP-Protocol-Version': '2025-06-18' });
let rpcId = 0;
const body = (name, args) => JSON.stringify({ jsonrpc: '2.0', id: (rpcId += 1), method: 'tools/call', params: { name, arguments: args } });

function tally(responses) {
  const out = { ok: 0, limited: 0, other: 0, retryAfter: [] };
  responses.forEach(response => {
    let result = null;
    try { result = response.status === 200 ? response.json().result : null; } catch (error) { result = null; }
    if (result && !result.isError) { out.ok += 1; return; }
    let code = `HTTP_${response.status}`;
    let retry = null;
    if (result && result.isError) { try { const parsed = JSON.parse(result.content[0].text); code = parsed.code; retry = parsed.retry_after_s; } catch (error) { code = 'BAD_ERROR_BODY'; } }
    if (code === 'RATE_LIMITED') { out.limited += 1; out.retryAfter.push(retry); } else { out.other += 1; }
  });
  return out;
}
function burst(token, tool, argsFor, count) {
  const responses = [];
  for (let start = 0; start < count; start += 50) {
    const batch = [];
    for (let i = start; i < Math.min(count, start + 50); i += 1) batch.push(['POST', `${BASE_URL}/api/mcp`, body(tool, argsFor(i)), { headers: headers(token) }]);
    http.batch(batch).forEach(response => responses.push(response));
  }
  return tally(responses);
}
const utcMinute = () => Math.floor(Date.now() / 60000);
/** Sleep to second 2 of a UTC minute so a short burst cannot straddle the window boundary. */
function startOfWindow() {
  const secondsIntoMinute = (Date.now() % 60000) / 1000;
  sleep(secondsIntoMinute < 2.5 ? 2.5 - secondsIntoMinute : 62.5 - secondsIntoMinute);
}
function expect(label, condition) {
  if (!check(null, { [label]: () => condition })) quotaViolations.add(1);
}
/** Run `attempt` in a fresh minute window until it ran entirely inside one window (max 3 tries); returns its result. */
function inOneWindow(attempt) {
  for (let tries = 0; tries < 3; tries += 1) {
    startOfWindow();
    const minute = utcMinute();
    const result = attempt();
    if (utcMinute() === minute) return result;
  }
  expect('a burst fits in one UTC-minute window', false);
  return null;
}

export default function quota() {
  if (!BASE_URL) throw new Error('BASE_URL is required (the STAGING origin)');
  if (!/^[A-Za-z0-9-]{4,40}$/.test(RUN_ID)) throw new Error('RUN_ID is required (4-40 letters, digits or dashes)');
  if (users.length < 2 || !users[0].token || !users[0].token2 || !users[1].token) throw new Error('QUOTA_FILE needs [{token, token2}, {token}]');
  const [u1, u2] = [users[0], users[1]];

  // 1 + 2: read class, per user
  const reads = inOneWindow(() => {
    const first = burst(u1.token, 'pa.whoami', () => ({}), 130);
    const sameUserOtherToken = burst(u1.token2, 'pa.whoami', () => ({}), 1);
    const otherUser = burst(u2.token, 'pa.whoami', () => ({}), 1);
    return { first, sameUserOtherToken, otherUser };
  });
  if (reads) {
    expect('read: exactly 120 of 130 succeed', reads.first.ok === 120);
    expect('read: exactly 10 are RATE_LIMITED', reads.first.limited === 10);
    expect('read: no other failure', reads.first.other === 0);
    expect('read: retry_after_s is an integer in 1..60', reads.first.retryAfter.every(value => Number.isInteger(value) && value >= 1 && value <= 60));
    expect('quota is per user: the same user\'s other token is RATE_LIMITED', reads.sameUserOtherToken.limited === 1);
    expect('quota is per user: another user is unaffected', reads.otherUser.ok === 1);
  }

  // 3: write class
  const writes = inOneWindow(() => burst(u1.token, 'pa.goals.create', i => ({ text: `quota ${RUN_ID} ${i}`, idempotency_key: `${RUN_ID}-q-${Date.now()}-${i}` }), 35));
  if (writes) {
    expect('write: exactly 30 of 35 succeed', writes.ok === 30);
    expect('write: exactly 5 are RATE_LIMITED', writes.limited === 5);
    expect('write: no other failure', writes.other === 0);
    expect('write: retry_after_s is an integer in 1..60', writes.retryAfter.every(value => Number.isInteger(value) && value >= 1 && value <= 60));
  }

  // 4: the window rolls
  startOfWindow();
  const rolled = burst(u1.token, 'pa.whoami', () => ({}), 1);
  expect('window rolls: a read succeeds in the next minute', rolled.ok === 1);

  // 5: the daily search class (optional, ~20 minutes)
  if (__ENV.QUOTA_SEARCH_DAY) {
    const minutesToMidnight = 1440 - (Math.floor(Date.now() / 60000) % 1440);
    expect('search-day: at least 25 minutes before UTC midnight', minutesToMidnight >= 25);
    let done = 0;
    while (done < 2000 && minutesToMidnight >= 25) {
      const want = Math.min(115, 2000 - done);
      const step = inOneWindow(() => burst(u1.token, 'pa.knowledge.search', i => ({ q: `quota ${RUN_ID} ${done + i}`, limit: 1 }), want));
      if (!step) break;
      expect('search-day: calls under the quota succeed', step.ok === want);
      done += step.ok;
    }
    if (done === 2000) {
      startOfWindow();
      const over = burst(u1.token, 'pa.knowledge.search', () => ({ q: `quota ${RUN_ID} over`, limit: 1 }), 1);
      expect('search-day: the 2001st search is RATE_LIMITED', over.limited === 1);
      expect('search-day: retry_after_s is at most one day', over.retryAfter.every(value => Number.isInteger(value) && value >= 1 && value <= 86400));
    }
  }
}

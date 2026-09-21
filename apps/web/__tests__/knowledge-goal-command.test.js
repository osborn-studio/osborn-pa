import { describe, it, expect, vi } from 'vitest';
import { GOAL_HORIZONS } from '@osborn-pa/domain';
import { parseGoalCommand, createGoalCommandHandler } from '../app/api/lib/knowledge/goal-command.js';
const id = '11111111-1111-4111-8111-111111111111';
const command = () => ({ operation: 'confirm', knowledge_id: id, review_id: id, intent_uuid: id, confirmed: true,
  pin: { item_id: id, revision_id: id, capture_epoch: '1', body_hash: 'a'.repeat(64), review_hash: 'b'.repeat(64) },
  goal: { text: 'Follow up', column: 'today' } });
const req = body => new Request('http://local/api/knowledge-goal', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://local' }, body: JSON.stringify(body) });
function harness({ principal = { userId: id, source: 'session' }, env = { KNOWLEDGE_GOAL_COMMAND: 'owner', OWNER_USER_ID: id }, result = { data: { pin: command().pin } } } = {}) {
  const rpc = vi.fn().mockResolvedValue(result), resolveUser = vi.fn().mockResolvedValue(principal), getSupabase = vi.fn(() => ({ rpc }));
  return { rpc, resolveUser, getSupabase, handler: createGoalCommandHandler({ resolveUser, getSupabase, env }) };
}
describe('bounded knowledge goal API (unit contracts, not database proof)', () => {
  it.each(GOAL_HORIZONS)('preserves canonical goal board %s', column => {
    const input = command(); input.goal = { text: 'T', column, clientColumnIntent: column, note: 'N', targetDate: '2026-09-21' };
    expect(parseGoalCommand(input).goal).toEqual({ ...input.goal, source: 'knowledge' });
  });
  it('retains the canonical today default and exact quote bytes', () => {
    const input = command(); delete input.goal.column; input.selected_quote = ' exact\nquote ';
    expect(parseGoalCommand(input)).toMatchObject({ selected_quote: input.selected_quote, goal: { column: 'today' } });
  });
  it.each([
    b => { b.user_id = id; }, b => { b.confirmed = false; }, b => { b.intent_uuid = 'not-uuid'; },
    b => { b.pin.capture_epoch = 1; }, b => { b.pin.body_hash = ''; }, b => { b.pin.extra = 1; },
    b => { b.goal.title = 'Legacy ambiguous alias'; }, b => { b.goal.text = ' '; },
    b => { b.goal.column = 'someday'; }, b => { b.goal.clientColumnIntent = 'tomorrow'; },
    b => { b.goal.text = 'bad\0text'; }, b => { b.selected_quote = '\ud800'; }, b => { b.goal.source = 'manual'; }, b => { b.goal.note = 42; }, b => { b.goal.pinnedPriority = 'false'; },
    b => { b.goal.priorityScore = '42'; }, b => { b.goal.parentGoalId = 'bad'; }, b => { b.goal.rolloverPolicy = 'bad'; },
    b => { b.goal.targetDate = '2026-02-30'; }, b => { b.goal.dueAt = 'tomorrow'; }, b => { b.selected_quote = ''; },
  ])('rejects malformed/ambiguous intent without coercion', mutate => {
    const input = command(); mutate(input); expect(() => parseGoalCommand(input)).toThrow('INVALID_GOAL_COMMAND');
  });
  it.each([null, { userId: id, source: 'owner_fallback' }, { userId: id, source: 'integration_token' }, { userId: id, source: 'inbox_token' }])('requires a real session', async principal => {
    const h = harness({ principal }); expect((await h.handler(req(command()))).status).toBe(401); expect(h.rpc).not.toHaveBeenCalled();
    expect(h.resolveUser).toHaveBeenCalledWith(expect.anything(), { integrationToken: null });
  });
  it.each([{}, { KNOWLEDGE_GOAL_COMMAND: 'on', OWNER_USER_ID: id }, { KNOWLEDGE_GOAL_COMMAND: 'owner', OWNER_USER_ID: '22222222-2222-4222-8222-222222222222' }])('defaults off and limits rollout to explicit owner', async env => {
    const h = harness({ env }); expect((await h.handler(req(command()))).status).toBe(403); expect(h.getSupabase).not.toHaveBeenCalled();
  });
  it('preflight obtains server pins with no creation RPC', async () => {
    const h = harness(); const response = await h.handler(req({ operation: 'preflight', knowledge_id: id, review_id: id }));
    expect(response.status).toBe(200); expect(response.headers.get('cache-control')).toBe('no-store');
    expect(h.rpc).toHaveBeenCalledWith('knowledge_goal_preflight', { p_user: id, p_saved: id, p_review: id });
  });
  it('bounded streaming body fails before database', async () => {
    const h = harness(); const input = command(); input.goal.note = 'x'.repeat(33000);
    expect((await h.handler(req(input))).status).toBe(413); expect(h.rpc).not.toHaveBeenCalled();
  });
  it.each(['GOAL_NOT_FOUND', 'IDEMPOTENCY_CONFLICT', 'GOAL_SOURCE_STALE', 'GOAL_REVIEW_RESOLVED', 'GOAL_QUOTE_MISMATCH'])('maps stable error %s without retry/fallback', async code => {
    const h = harness({ result: { error: { message: code } } }); const result = await h.handler(req(command()));
    expect(result.status).toBe(code === 'GOAL_NOT_FOUND' ? 404 : 409); expect(await result.json()).toEqual({ error: code }); expect(h.rpc).toHaveBeenCalledTimes(1);
  });
  it('missing schema and unknown private database errors fail closed', async () => {
    const h = harness({ result: { error: { code: '42883', message: 'PRIVATE SQL AND SOURCE' } } });
    const result = await h.handler(req(command())); expect(result.status).toBe(503);
    expect(await result.json()).toEqual({ error: 'GOAL_COMMAND_UNAVAILABLE' });
  });
  it('keeps the same intent and pins on repeated delivery and maps existing goal wire shape', async () => {
    const data = { ok: true, intent_uuid: id, goal: { id, title: 'Follow up', column_name: 'lifetime', notes: 'N', done: false }, link: { id, target_id: id } };
    const h = harness({ result: { data } }); const input = command();
    const first = await (await h.handler(req(input))).json(); const second = await (await h.handler(req(input))).json();
    expect(second).toEqual(first); expect(first.goal).toMatchObject({ id, text: 'Follow up', column: 'lifetime', note: 'N', done: false });
    expect(h.rpc.mock.calls[0]).toEqual(h.rpc.mock.calls[1]); expect(h.rpc.mock.calls[0][1].p_intent).toBe(input.intent_uuid);
  });
});

it('rejects foreign or missing origins and invalid media types before database access',async()=>{
 const h=harness();
 for(const headers of [{'content-type':'application/json'},{'content-type':'application/json',origin:'https://other.test'},{'content-type':'application/json',origin:'http://local','sec-fetch-site':'cross-site'}]) {
  expect((await h.handler(new Request('http://local/api/knowledge-goal',{method:'POST',headers,body:JSON.stringify(command())}))).status).toBe(403);
 }
 expect((await h.handler(new Request('http://local/api/knowledge-goal',{method:'POST',headers:{'content-type':'application/jsonx',origin:'http://local'},body:JSON.stringify(command())}))).status).toBe(400);
 expect(h.rpc).not.toHaveBeenCalled();
});
it('client abort stops a stalled request before database access',async()=>{
 const h=harness(),controller=new AbortController();
 const pending=h.handler(new Request('http://local/api/knowledge-goal',{method:'POST',headers:{'content-type':'application/json',origin:'http://local'},signal:controller.signal,body:new ReadableStream({start(){}}),duplex:'half'}));
 controller.abort();expect((await pending).status).toBe(408);expect(h.rpc).not.toHaveBeenCalled();
});

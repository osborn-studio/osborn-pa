// Personal API tokens and service principals (second-user design §3.1, P0-a1): the JS side only
// hashes well-formed tokens and forwards the sha256 hex to service-only RPCs. Nothing in the
// routes uses it yet (P0-b wires resolve-user).
import { expect, it, vi } from 'vitest';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  AGENT_SCOPES, API_TOKEN_KINDS, SERVICE_PRINCIPAL_KINDS, hashToken, isTokenShape, issueApiToken, resolveApiToken, resolveServicePrincipal,
} from '../app/api/lib/auth/api-token.js';

const token = () => randomBytes(32).toString('base64url');
const db = reply => ({ rpc: vi.fn(async () => { if (reply instanceof Error) throw reply; return reply; }) });

it('hashToken is sha256 hex of the 43-character base64url token', () => {
  const t = 'A'.repeat(43);
  expect(hashToken(t)).toBe(createHash('sha256').update(t, 'utf8').digest('hex'));
  expect(hashToken(t)).toMatch(/^[0-9a-f]{64}$/);
  const real = token();
  expect(hashToken(real)).toBe(createHash('sha256').update(real).digest('hex'));
  expect(hashToken(real)).not.toBe(hashToken(token()));
});

it('rejects anything that is not exactly a 43-character base64url string', () => {
  expect(isTokenShape(token())).toBe(true);
  for (const bad of [null, undefined, 42, '', 'A'.repeat(42), 'A'.repeat(44), 'A'.repeat(42) + '=', 'A'.repeat(42) + '+',
    'A'.repeat(42) + '/', 'A'.repeat(42) + ' ', ' ' + 'A'.repeat(42), 'A'.repeat(42) + '\n', randomBytes(32).toString('base64')]) {
    expect(isTokenShape(bad)).toBe(false);
    expect(() => hashToken(bad)).toThrow(/TOKEN_SHAPE/);
  }
});

it('resolveApiToken forwards only the hash and maps the RPC answer', async () => {
  const t = token(), id = randomUUID(), user = randomUUID();
  const x = db({ data: { ok: true, id, user_id: user, kind: 'clipper' }, error: null });
  // A database that predates the agent gateway answers without scopes / expires_at: non-agent kinds still resolve.
  expect(await resolveApiToken(x, t)).toEqual({ ok: true, id, userId: user, kind: 'clipper', scopes: [], expiresAt: null });
  expect(x.rpc).toHaveBeenCalledWith('resolve_api_token', { p_hash: hashToken(t) });
  expect(JSON.stringify(x.rpc.mock.calls)).not.toContain(t);
});

it('resolveApiToken never reaches the database for malformed tokens and fails closed on errors', async () => {
  const x = db({ data: { ok: true, id: randomUUID(), user_id: randomUUID(), kind: 'bot' }, error: null });
  for (const bad of [null, '', 'Bearer x', 'A'.repeat(42), 'A'.repeat(44), randomBytes(32).toString('base64')]) {
    expect(await resolveApiToken(x, bad)).toEqual({ ok: false, code: 'TOKEN_SHAPE' });
  }
  expect(x.rpc).not.toHaveBeenCalled();
  expect(await resolveApiToken(db({ data: { ok: false, code: 'NOT_FOUND' }, error: null }), token())).toEqual({ ok: false, code: 'NOT_FOUND' });
  expect(await resolveApiToken(db({ data: null, error: { message: 'x' } }), token())).toEqual({ ok: false, code: 'TOKEN_RESOLVE_FAILED' });
  expect(await resolveApiToken(db(new Error('network')), token())).toEqual({ ok: false, code: 'TOKEN_RESOLVE_FAILED' });
  expect(await resolveApiToken(db({ data: { ok: true, kind: 'clipper' }, error: null }), token())).toEqual({ ok: false, code: 'TOKEN_RESOLVE_FAILED' });
  expect(await resolveApiToken(db({ data: { ok: true, id: randomUUID(), user_id: 'owner', kind: 'clipper' }, error: null }), token())).toEqual({ ok: false, code: 'TOKEN_RESOLVE_FAILED' });
  expect(await resolveApiToken(null, token())).toEqual({ ok: false, code: 'TOKEN_RESOLVE_FAILED' });
});

it('resolveServicePrincipal mirrors the token path with a tenant scope', async () => {
  const t = token(), id = randomUUID(), owner = randomUUID();
  const x = db({ data: { ok: true, id, kind: 'owner_integration', tenant_scope: { users: [owner] } }, error: null });
  expect(await resolveServicePrincipal(x, t)).toEqual({ ok: true, id, kind: 'owner_integration', tenantScope: { users: [owner] } });
  expect(x.rpc).toHaveBeenCalledWith('resolve_service_principal', { p_hash: hashToken(t) });
  expect(await resolveServicePrincipal(x, 'nope')).toEqual({ ok: false, code: 'TOKEN_SHAPE' });
  expect(await resolveServicePrincipal(db({ data: { ok: false, code: 'NOT_FOUND' }, error: null }), t)).toEqual({ ok: false, code: 'NOT_FOUND' });
  expect(await resolveServicePrincipal(db({ data: null, error: { message: 'x' } }), t)).toEqual({ ok: false, code: 'TOKEN_RESOLVE_FAILED' });
  expect(await resolveServicePrincipal(db({ data: { ok: true, id, kind: 'cron', tenant_scope: {} }, error: null }), t)).toEqual({ ok: false, code: 'TOKEN_RESOLVE_FAILED' });
  expect(await resolveServicePrincipal(db({ data: { ok: true, id, kind: 'brain_worker', tenant_scope: [] }, error: null }), t)).toEqual({ ok: false, code: 'TOKEN_RESOLVE_FAILED' });
  expect(SERVICE_PRINCIPAL_KINDS).toEqual(['owner_integration', 'brain_worker', 'materializer_device', 'scheduler']);
});

it('issueApiToken validates the kind and label locally and passes RPC outcomes through', async () => {
  const t = token(), id = randomUUID(), created_at = '2026-10-10T00:00:00+00:00';
  const x = db({ data: { ok: true, id, token: t, kind: 'clipper', label: 'Safari', created_at }, error: null });
  expect(await issueApiToken(x, 'clipper', 'Safari')).toEqual({ ok: true, id, token: t, kind: 'clipper', label: 'Safari', createdAt: created_at });
  expect(x.rpc).toHaveBeenCalledWith('issue_api_token', { p_kind: 'clipper', p_label: 'Safari' });
  expect(await issueApiToken(x, 'bot')).toEqual({ ok: true, id, token: t, kind: 'clipper', label: 'Safari', createdAt: created_at });
  expect(x.rpc).toHaveBeenLastCalledWith('issue_api_token', { p_kind: 'bot', p_label: null });
  for (const bad of ['calendar_feed', '', null, 'CLIPPER']) expect(await issueApiToken(x, bad, 'x')).toEqual({ ok: false, code: 'TOKEN_KIND_INVALID' });
  for (const bad of ['x'.repeat(81), 42]) expect(await issueApiToken(x, 'clipper', bad)).toEqual({ ok: false, code: 'INVALID_INPUT' });
  expect(x.rpc).toHaveBeenCalledTimes(2);
  expect(await issueApiToken(db({ data: { ok: false, code: 'TOKEN_LIMIT' }, error: null }), 'clipper', 'x')).toEqual({ ok: false, code: 'TOKEN_LIMIT' });
  expect(await issueApiToken(db({ data: null, error: { message: 'ACCESS_AUTH_REQUIRED' } }), 'clipper', 'x')).toEqual({ ok: false, code: 'TOKEN_ISSUE_FAILED' });
  expect(await issueApiToken(db(new Error('network')), 'clipper', 'x')).toEqual({ ok: false, code: 'TOKEN_ISSUE_FAILED' });
  expect(await issueApiToken(db({ data: { ok: true, id, token: 'short', kind: 'clipper', label: null, created_at }, error: null }), 'clipper', 'x')).toEqual({ ok: false, code: 'TOKEN_ISSUE_FAILED' });
});

const AGENT_ROW = (extra = {}) => ({ ok: true, id: randomUUID(), user_id: randomUUID(), kind: 'agent', scopes: ['knowledge:read', 'life:write'], expires_at: '2026-11-22T00:00:00+00:00', ...extra });

it('the agent kind and its scope set are part of the module contract (spec §3.1)', () => {
  expect(API_TOKEN_KINDS).toEqual(['clipper', 'ima_connector', 'bot', 'agent']);
  expect(AGENT_SCOPES).toEqual(['knowledge:read', 'knowledge:capture', 'life:read', 'life:write']);
});

it('resolveApiToken returns scopes and expiry, and requires both to be valid for an agent token', async () => {
  const t = token(), row = AGENT_ROW();
  expect(await resolveApiToken(db({ data: row, error: null }), t)).toEqual({ ok: true, id: row.id, userId: row.user_id, kind: 'agent', scopes: ['knowledge:read', 'life:write'], expiresAt: '2026-11-22T00:00:00+00:00' });
  // legacy scopes on a non-agent kind are passed through untouched ({'clip','read'} is historical data)
  const clip = { ok: true, id: randomUUID(), user_id: randomUUID(), kind: 'clipper', scopes: ['clip', 'read'], expires_at: null };
  expect((await resolveApiToken(db({ data: clip, error: null }), t)).scopes).toEqual(['clip', 'read']);
  const failed = { ok: false, code: 'TOKEN_RESOLVE_FAILED' };
  for (const bad of [
    AGENT_ROW({ expires_at: null }), AGENT_ROW({ expires_at: undefined }), AGENT_ROW({ expires_at: 'soon' }), AGENT_ROW({ expires_at: 42 }),
    AGENT_ROW({ scopes: [] }), AGENT_ROW({ scopes: undefined }), AGENT_ROW({ scopes: ['life:read', 'admin'] }), AGENT_ROW({ scopes: 'life:read' }), AGENT_ROW({ scopes: [1] }),
    { ...clip, scopes: 'clip' }, { ...clip, scopes: [null] }, { ...clip, expires_at: 'soon' }]) {
    expect(await resolveApiToken(db({ data: bad, error: null }), t)).toEqual(failed);
  }
});

it('issueApiToken issues an agent token with scopes and an expiry, and sends them to the RPC', async () => {
  const t = token(), id = randomUUID(), created_at = '2026-10-23T00:00:00+00:00', expires_at = '2026-11-22T00:00:00+00:00';
  const reply = { data: { ok: true, id, token: t, kind: 'agent', label: 'Claude Code', created_at, scopes: ['knowledge:read', 'life:write'], expires_at }, error: null };
  const x = db(reply);
  expect(await issueApiToken(x, 'agent', 'Claude Code', { scopes: ['life:write', 'knowledge:read', 'life:write'], expiresInSeconds: 30 * 86400 }))
    .toEqual({ ok: true, id, token: t, kind: 'agent', label: 'Claude Code', createdAt: created_at, scopes: ['knowledge:read', 'life:write'], expiresAt: expires_at });
  expect(x.rpc).toHaveBeenCalledWith('issue_api_token', { p_kind: 'agent', p_label: 'Claude Code', p_scopes: ['life:write', 'knowledge:read'], p_expires_in_seconds: 30 * 86400 });
  // local validation: nothing reaches the database
  const y = db(reply);
  for (const [options, code] of [
    [undefined, 'TOKEN_SCOPES_INVALID'], [{ expiresInSeconds: 3600 }, 'TOKEN_SCOPES_INVALID'], [{ scopes: [], expiresInSeconds: 3600 }, 'TOKEN_SCOPES_INVALID'], [{ scopes: ['root'], expiresInSeconds: 3600 }, 'TOKEN_SCOPES_INVALID'],
    [{ scopes: 'life:read', expiresInSeconds: 3600 }, 'TOKEN_SCOPES_INVALID'], [{ scopes: [null], expiresInSeconds: 3600 }, 'TOKEN_SCOPES_INVALID'],
    [{ scopes: ['life:read'] }, 'TOKEN_EXPIRY_INVALID'], [{ scopes: ['life:read'], expiresInSeconds: 3599 }, 'TOKEN_EXPIRY_INVALID'], [{ scopes: ['life:read'], expiresInSeconds: 7776001 }, 'TOKEN_EXPIRY_INVALID'],
    [{ scopes: ['life:read'], expiresInSeconds: 3600.5 }, 'TOKEN_EXPIRY_INVALID'], [{ scopes: ['life:read'], expiresInSeconds: '3600' }, 'TOKEN_EXPIRY_INVALID']]) {
    expect(await issueApiToken(y, 'agent', 'x', options)).toEqual({ ok: false, code });
  }
  expect(y.rpc).not.toHaveBeenCalled();
  // bounds are inclusive
  expect((await issueApiToken(y, 'agent', 'x', { scopes: ['life:read'], expiresInSeconds: 3600 })).ok).toBe(true);
  expect((await issueApiToken(y, 'agent', 'x', { scopes: ['life:read'], expiresInSeconds: 7776000 })).ok).toBe(true);
  // an incomplete agent answer is a failure, not a half-credential
  for (const broken of [{ scopes: undefined }, { expires_at: undefined }, { scopes: ['admin'] }]) {
    expect(await issueApiToken(db({ data: { ...reply.data, ...broken }, error: null }), 'agent', 'x', { scopes: ['life:read'], expiresInSeconds: 3600 })).toEqual({ ok: false, code: 'TOKEN_ISSUE_FAILED' });
  }
});

it('other kinds are issued exactly as before and refuse scopes or an expiry', async () => {
  const t = token(), id = randomUUID(), created_at = '2026-10-10T00:00:00+00:00';
  const x = db({ data: { ok: true, id, token: t, kind: 'ima_connector', label: null, created_at }, error: null });
  expect(await issueApiToken(x, 'ima_connector')).toEqual({ ok: true, id, token: t, kind: 'ima_connector', label: null, createdAt: created_at });
  expect(x.rpc).toHaveBeenCalledWith('issue_api_token', { p_kind: 'ima_connector', p_label: null });
  expect(await issueApiToken(x, 'clipper', 'x', { scopes: ['life:read'] })).toEqual({ ok: false, code: 'INVALID_INPUT' });
  expect(await issueApiToken(x, 'clipper', 'x', { expiresInSeconds: 3600 })).toEqual({ ok: false, code: 'INVALID_INPUT' });
  expect(x.rpc).toHaveBeenCalledTimes(1);
});

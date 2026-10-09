import { describe, it, expect, vi } from 'vitest';
import { channelBindingFor, telegramDestination, ownerTelegramSenderAuthorized, completeTelegramLink, grantedUsers, envTelegramAllowlist, isOwner } from '../app/api/lib/channel-binding.js';
const OWNER = '9f250d89-20be-47bc-9e69-2d8e64ee88e9', B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const db = (impl) => ({ getDb: () => ({ rpc: vi.fn(impl) }) });
const forRow = (row) => db(async (name, args) => ({ data: name === 'channel_binding_for' ? row : null, error: null, args }));
const env = { OWNER_USER_ID: OWNER, TELEGRAM_CHAT_ID: '99999', TELEGRAM_ALLOWED_CHAT_IDS: '99999,-100123' };

describe('channelBindingFor', () => {
  it('returns null for no row or a malformed user id, throws on lookup errors or malformed rows', async () => {
    expect(await channelBindingFor(OWNER, 'telegram', forRow(null))).toBe(null);
    expect(await channelBindingFor('nope', 'telegram', forRow({ external_id: '1' }))).toBe(null);
    expect(await channelBindingFor(OWNER, 'telegram', forRow({ external_id: '1' }))).toEqual({ external_id: '1', verified_at: null, revoked_at: null });
    expect(await channelBindingFor(OWNER, 'telegram', forRow({ external_id: '1', verified_at: null, revoked_at: 'r' }))).toEqual({ external_id: '1', verified_at: null, revoked_at: 'r' });
    await expect(channelBindingFor(OWNER, 'telegram', db(async () => ({ data: null, error: { message: 'x' } })))).rejects.toThrow('channel_binding_unavailable');
    await expect(channelBindingFor(OWNER, 'telegram', forRow({ external_id: 'bad id!' }))).rejects.toThrow('channel_binding_unavailable');
    await expect(channelBindingFor(OWNER, 'telegram', forRow('string'))).rejects.toThrow('channel_binding_unavailable');
  });
});
describe('telegramDestination', () => {
  it('verified binding wins; unverified row means skip; owner-only env fallback without a row', async () => {
    expect(await telegramDestination(OWNER, env, forRow({ external_id: '31337', verified_at: 'x' }))).toEqual({ chatId: '31337', source: 'binding' });
    expect(await telegramDestination(OWNER, env, forRow({ external_id: '31337', verified_at: null }))).toBe(null);
    expect(await telegramDestination(OWNER, env, forRow(null))).toEqual({ chatId: '99999', source: 'env_fallback' });
    // Regression (Codex P1): an explicit unbind leaves a revoked row, so the env fallback never returns.
    expect(await telegramDestination(OWNER, env, forRow({ external_id: '99999', verified_at: null, revoked_at: '2026-10-11T00:00:00Z' }))).toBe(null);
    expect(await telegramDestination(OWNER.toUpperCase(), env, forRow(null))).toEqual({ chatId: '99999', source: 'env_fallback' });
    expect(await telegramDestination(OWNER, { ...env, TELEGRAM_CHAT_ID: ' ' }, forRow(null))).toBe(null);
    expect(await telegramDestination(B, env, forRow(null))).toBe(null);
    expect(await telegramDestination(B, env, forRow({ external_id: '4242', verified_at: 'x' }))).toEqual({ chatId: '4242', source: 'binding' });
    expect(await telegramDestination(B, { TELEGRAM_CHAT_ID: '99999' }, forRow(null))).toBe(null);
  });
});
describe('ownerTelegramSenderAuthorized', () => {
  it('bound owner: only the bound sender; env allowlist ignored', async () => {
    const deps = forRow({ external_id: '12345', verified_at: 'x' });
    expect(await ownerTelegramSenderAuthorized({ senderId: 12345, chatId: 12345 }, env, deps)).toBe(true);
    expect(await ownerTelegramSenderAuthorized({ senderId: '12345', chatId: 12345 }, env, deps)).toBe(true);
    expect(await ownerTelegramSenderAuthorized({ senderId: 99999, chatId: 99999 }, env, deps)).toBe(false);
    expect(await ownerTelegramSenderAuthorized({ senderId: 12345, chatId: 12345 }, env, forRow({ external_id: '12345', verified_at: null }))).toBe(false);
    // Regression (Codex P1): after unbind the revoked row blocks both the old sender and the env allowlist.
    const revoked = forRow({ external_id: '99999', verified_at: null, revoked_at: '2026-10-11T00:00:00Z' });
    expect(await ownerTelegramSenderAuthorized({ senderId: 99999, chatId: 99999 }, env, revoked)).toBe(false);
    expect(await ownerTelegramSenderAuthorized({ senderId: 12345, chatId: 12345 }, env, revoked)).toBe(false);
  });
  it('unbound owner: sender and chat must both be in a non-empty env allowlist; nothing else passes', async () => {
    const deps = forRow(null);
    expect(await ownerTelegramSenderAuthorized({ senderId: 99999, chatId: 99999 }, env, deps)).toBe(true);
    expect(await ownerTelegramSenderAuthorized({ senderId: 12345, chatId: 99999 }, env, deps)).toBe(false);
    expect(await ownerTelegramSenderAuthorized({ senderId: 99999, chatId: -100123 }, env, deps)).toBe(true); // chat gate is the caller's (private-only)
    expect(await ownerTelegramSenderAuthorized({ senderId: 99999, chatId: 99999 }, { ...env, TELEGRAM_ALLOWED_CHAT_IDS: '', TELEGRAM_CHAT_ID: '' }, deps)).toBe(false);
    expect(await ownerTelegramSenderAuthorized({ senderId: 99999, chatId: 99999 }, { ...env, OWNER_USER_ID: '' }, deps)).toBe(false);
    for (const senderId of [undefined, null, '', 'abc', '1e3', {}]) expect(await ownerTelegramSenderAuthorized({ senderId, chatId: 99999 }, env, deps)).toBe(false);
    await expect(ownerTelegramSenderAuthorized({ senderId: 99999, chatId: 99999 }, env, db(async () => ({ data: null, error: { message: 'x' } })))).rejects.toThrow();
  });
});
describe('completeTelegramLink', () => {
  it('validates before the database, maps results and failures', async () => {
    const rpc = vi.fn(async () => ({ data: { ok: true, user_id: B, external_id: '4242', verified_at: 'x' }, error: null }));
    const deps = { getDb: () => ({ rpc }) };
    const nonce = 'Qm9vdHN0cmFwLW5vbmNlLTEyMzQ1Njc4OTAxMjM0NTY3ODk';
    expect(await completeTelegramLink('short', 4242, deps)).toEqual({ ok: false, code: 'CHANNEL_LINK_INVALID' });
    expect(await completeTelegramLink(nonce, 'bad id!', deps)).toEqual({ ok: false, code: 'CHANNEL_LINK_INVALID' });
    expect(rpc).not.toHaveBeenCalled();
    expect(await completeTelegramLink(` ${nonce} `, 4242, deps)).toEqual({ ok: true, user_id: B, external_id: '4242' });
    expect(rpc).toHaveBeenCalledWith('channel_link_complete', { p_channel: 'telegram', p_nonce: nonce, p_external_id: '4242' });
    rpc.mockResolvedValueOnce({ data: { ok: false, code: 'CHANNEL_BINDING_CONFLICT' }, error: null });
    expect(await completeTelegramLink(nonce, 4242, deps)).toEqual({ ok: false, code: 'CHANNEL_BINDING_CONFLICT' });
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'x' } });
    expect(await completeTelegramLink(nonce, 4242, deps)).toEqual({ ok: false, code: 'CHANNEL_LINK_UNAVAILABLE' });
    rpc.mockResolvedValueOnce({ data: { ok: false }, error: null });
    expect(await completeTelegramLink(nonce, 4242, deps)).toEqual({ ok: false, code: 'CHANNEL_LINK_INVALID' });
  });
});
describe('grantedUsers / helpers', () => {
  it('returns canonical unique ids in order, ignores junk rows, throws on errors, refuses bad feature names', async () => {
    const rows = [{ user_id: OWNER.toUpperCase() }, { user_id: B }, { user_id: OWNER }, { user_id: 'junk' }, null, 7];
    expect(await grantedUsers('brain_machine', db(async () => ({ data: rows, error: null })))).toEqual([OWNER, B]);
    expect(await grantedUsers('Bad-Name', db(async () => ({ data: rows, error: null })))).toEqual([]);
    await expect(grantedUsers('brain_machine', db(async () => ({ data: null, error: { message: 'x' } })))).rejects.toThrow('feature_grant_users_unavailable');
    await expect(grantedUsers('brain_machine', db(async () => ({ data: {}, error: null })))).rejects.toThrow('feature_grant_users_unavailable');
    expect(envTelegramAllowlist({ TELEGRAM_ALLOWED_CHAT_IDS: ' 1, ,2 ' })).toEqual(['1', '2']);
    expect(envTelegramAllowlist({ TELEGRAM_CHAT_ID: '3' })).toEqual(['3']);
    expect(envTelegramAllowlist({})).toEqual([]);
    expect(isOwner(OWNER, env)).toBe(true); expect(isOwner(B, env)).toBe(false); expect(isOwner(OWNER, {})).toBe(false);
  });
});

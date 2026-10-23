// /auth/callback (second-user §4.1): invite links carry token_hash&type=invite and are verified with
// verifyOtp, then land on /auth/set-password?from=invite; the PKCE `code` branch is unchanged. W2 (2026-10-23):
// the session cookies are written onto the redirect this route returns, and a verified invite link is audited.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const auth = { exchangeCodeForSession: vi.fn(), verifyOtp: vi.fn() };
let pending;
const applyCookies = vi.fn(response => { for (const c of pending) response.cookies.set(c.name, c.value, c.options); response.headers.set('x-applied', '1'); return response; });
const recordAudit = vi.fn(async () => {});
vi.mock('../lib/supabase/server', () => ({ createRouteHandlerSupabase: () => ({ supabase: { auth }, applyCookies }) }));
vi.mock('../app/api/lib/audit.js', () => ({ recordAudit }));
const { GET } = await import('../app/auth/callback/route.js');
const callRaw = async (qs) => GET(new Request(`https://pa.example/auth/callback${qs}`));
const call = async (qs) => (await callRaw(qs)).headers.get('location');
const USER = '11111111-1111-4111-8111-111111111111';

beforeEach(() => {
  pending = [{ name: 'sb-x-auth-token', value: 'base64-abc', options: { path: '/', sameSite: 'lax', maxAge: 100 } }];
  applyCookies.mockClear(); recordAudit.mockClear();
  auth.exchangeCodeForSession.mockReset().mockResolvedValue({ data: { user: { id: USER } }, error: null });
  auth.verifyOtp.mockReset().mockResolvedValue({ data: { user: { id: USER } }, error: null });
});

describe('auth callback', () => {
  it('invite: verifies the token hash and always lands on /auth/set-password (from=invite)', async () => {
    expect(await call('?token_hash=abc123&type=invite&next=%2Fauth%2Fset-password')).toBe('https://pa.example/auth/set-password?from=invite');
    expect(auth.verifyOtp).toHaveBeenCalledWith({ type: 'invite', token_hash: 'abc123' });
    expect(await call('?token_hash=abc123&type=invite&next=%2F%2Fevil.example')).toBe('https://pa.example/auth/set-password?from=invite');
    expect(await call('?token_hash=abc123&type=invite')).toBe('https://pa.example/auth/set-password?from=invite');
    expect(auth.exchangeCodeForSession).not.toHaveBeenCalled();
  });
  it('writes the session cookies onto the very redirect it returns, uncacheable', async () => {
    const res = await callRaw('?token_hash=abc123&type=invite');
    expect(applyCookies).toHaveBeenCalledWith(res);
    expect(res.headers.getSetCookie().join('\n')).toMatch(/sb-x-auth-token=base64-abc/);
    expect(res.headers.get('cache-control')).toMatch(/no-store/);
  });
  it('audits a verified invite link with the user id only (no token, no email)', async () => {
    await call('?token_hash=SECRETHASH&type=invite');
    expect(recordAudit).toHaveBeenCalledTimes(1);
    expect(recordAudit).toHaveBeenCalledWith({ userId: USER, event: 'invite.link_verified', payload: { via: 'token_hash' } });
    expect(JSON.stringify(recordAudit.mock.calls)).not.toContain('SECRETHASH');
    recordAudit.mockClear();
    await call('?code=c1&next=%2Fauth%2Fset-password');
    expect(recordAudit).toHaveBeenCalledWith({ userId: USER, event: 'invite.link_verified', payload: { via: 'code' } });
  });
  it('does not audit failures, non-invite links or a verification without a user id', async () => {
    auth.verifyOtp.mockResolvedValueOnce({ data: { user: null }, error: { code: 'otp_expired' } });
    await call('?token_hash=old&type=invite');
    await call('?token_hash=h&type=recovery&next=%2Fauth%2Freset%3Fstage%3Dset');
    await call('?code=c1&next=%2Fgoal');
    auth.verifyOtp.mockResolvedValueOnce({ data: {}, error: null });
    await call('?token_hash=h&type=invite');
    expect(recordAudit).not.toHaveBeenCalled();
  });
  it('an audit failure never breaks the redirect', async () => {
    recordAudit.mockRejectedValueOnce(new Error('db down'));
    expect(await call('?token_hash=abc123&type=invite')).toBe('https://pa.example/auth/set-password?from=invite');
  });
  it('other email OTP types honour a safe next; unknown types are refused', async () => {
    expect(await call('?token_hash=h&type=recovery&next=%2Fauth%2Freset%3Fstage%3Dset')).toBe('https://pa.example/auth/reset?stage=set');
    expect(await call('?token_hash=h&type=email&next=https%3A%2F%2Fevil.example')).toBe('https://pa.example/');
    auth.verifyOtp.mockClear();
    expect(await call('?token_hash=h&type=sms')).toBe('https://pa.example/login?error=auth_failed');
    expect(auth.verifyOtp).not.toHaveBeenCalled();
  });
  it('a failed, expired, used or malformed invite verification goes to the invite recovery page', async () => {
    for (const code of ['otp_expired', 'otp_disabled', 'validation_failed']) {
      auth.verifyOtp.mockResolvedValueOnce({ error: { message: 'Email link is invalid or has expired', code } });
      expect(await call('?token_hash=old&type=invite')).toBe('https://pa.example/auth/invite-expired');
    }
  });
  it('a failed verification of another email OTP type still goes to login with a stable error', async () => {
    auth.verifyOtp.mockResolvedValueOnce({ error: { message: 'expired', code: 'otp_expired' } });
    expect(await call('?token_hash=old&type=recovery&next=%2Fauth%2Freset%3Fstage%3Dset')).toBe('https://pa.example/login?error=auth_failed');
  });
  it('a failed PKCE exchange for the invite landing goes to the invite recovery page; others go to login', async () => {
    auth.exchangeCodeForSession.mockResolvedValue({ error: { message: 'invalid', code: 'bad_code_verifier' } });
    expect(await call('?code=c1&next=%2Fauth%2Fset-password')).toBe('https://pa.example/auth/invite-expired');
    expect(await call('?code=c1&next=%2Fgoal')).toBe('https://pa.example/login?error=auth_failed');
  });
  it('keeps the PKCE code exchange and the bare bounce', async () => {
    expect(await call('?code=c1&next=%2Fgoal')).toBe('https://pa.example/goal');
    expect(auth.exchangeCodeForSession).toHaveBeenCalledWith('c1');
    expect(await call('')).toBe('https://pa.example/login');
  });
});

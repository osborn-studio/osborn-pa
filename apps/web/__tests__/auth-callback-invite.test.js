// /auth/callback (second-user §4.1): invite links carry token_hash&type=invite and are verified with
// verifyOtp, then land on /auth/set-password; the PKCE `code` branch is unchanged.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const auth = { exchangeCodeForSession: vi.fn(), verifyOtp: vi.fn() };
vi.mock('../lib/supabase/server', () => ({ getServerSupabase: async () => ({ auth }) }));
const { GET } = await import('../app/auth/callback/route.js');
const call = async (qs) => (await GET(new Request(`https://pa.example/auth/callback${qs}`))).headers.get('location');

beforeEach(() => { auth.exchangeCodeForSession.mockReset().mockResolvedValue({ error: null }); auth.verifyOtp.mockReset().mockResolvedValue({ error: null }); });

describe('auth callback', () => {
  it('invite: verifies the token hash and always lands on /auth/set-password', async () => {
    expect(await call('?token_hash=abc123&type=invite&next=%2Fauth%2Fset-password')).toBe('https://pa.example/auth/set-password');
    expect(auth.verifyOtp).toHaveBeenCalledWith({ type: 'invite', token_hash: 'abc123' });
    expect(await call('?token_hash=abc123&type=invite&next=%2F%2Fevil.example')).toBe('https://pa.example/auth/set-password');
    expect(await call('?token_hash=abc123&type=invite')).toBe('https://pa.example/auth/set-password');
    expect(auth.exchangeCodeForSession).not.toHaveBeenCalled();
  });
  it('other email OTP types honour a safe next; unknown types are refused', async () => {
    expect(await call('?token_hash=h&type=recovery&next=%2Fauth%2Freset%3Fstage%3Dset')).toBe('https://pa.example/auth/reset?stage=set');
    expect(await call('?token_hash=h&type=email&next=https%3A%2F%2Fevil.example')).toBe('https://pa.example/');
    auth.verifyOtp.mockClear();
    expect(await call('?token_hash=h&type=sms')).toBe('https://pa.example/login?error=auth_failed');
    expect(auth.verifyOtp).not.toHaveBeenCalled();
  });
  it('a failed or expired invite verification goes to login with a stable error', async () => {
    auth.verifyOtp.mockResolvedValueOnce({ error: { message: 'Email link is invalid or has expired', code: 'otp_expired' } });
    expect(await call('?token_hash=old&type=invite')).toBe('https://pa.example/login?error=auth_failed');
  });
  it('keeps the PKCE code exchange and the bare bounce', async () => {
    expect(await call('?code=c1&next=%2Fgoal')).toBe('https://pa.example/goal');
    expect(auth.exchangeCodeForSession).toHaveBeenCalledWith('c1');
    expect(await call('')).toBe('https://pa.example/login');
  });
});

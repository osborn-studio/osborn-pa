'use client';
// app/auth/set-password/page.js — the invitee's first stop (second-user design §4.1). /auth/callback has
// verified the invite link (verifyOtp type=invite) and established a session; here the invitee chooses a
// password (same rules as the reset page's "set" stage), then the server marks the invite accepted
// (POST /api/invite/accept, idempotent) and the app opens only once that succeeded; a failed accept shows a
// retryable error and the button retries the accept alone (the password is already set). The database
// also reconciles acceptance on its own (admin list / resend / revoke), so this call is not the only path.
// W2 (2026-10-23): when the browser client has no session the page asks the server (GET /api/auth/session) before
// deciding; a server-only session sets the password through POST /api/auth/set-password. Only a definitive 401
// means the link is invalid (then the page offers "forgot password"); a transient failure is a retryable state.
// Bounded outcome events go to /api/auth/set-password/event (audit_log, user_id only; never the password).
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { stableAuthErrorCode } from '../../../lib/auth/errors';
import { getBrowserSupabase } from '../../../lib/supabase/client';
import { AUTH_S, onInputFocus, onInputBlur } from '../../auth-ui';

const MIN_PW = 8;
const STABLE_CODES = new Set(['email_not_confirmed', 'invalid_credentials', 'rate_limited', 'invalid_email', 'network_error', 'auth_error']);

// fire-and-forget; telemetry must never affect the flow
function reportEvent(event, code) {
  try {
    fetch('/api/auth/set-password/event', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(code ? { event, code } : { event }),
    }).catch(() => {});
  } catch { /* ignore */ }
}

// 'browser' | 'server' | 'none' (definitive) | 'unknown' (the server could not answer)
async function probeSession() {
  try {
    const { data } = await getBrowserSupabase().auth.getSession();
    if (data?.session) return 'browser';
  } catch { /* fall through to the server's view */ }
  try {
    const res = await fetch('/api/auth/session', { credentials: 'same-origin', cache: 'no-store' });
    if (res.status === 401) return 'none';
    const body = await res.json().catch(() => null);
    if (res.ok && body?.ok === true) return 'server';
  } catch { /* transient */ }
  return 'unknown';
}

export default function SetPasswordPage() {
  const t = useTranslations('auth');
  const [stage, setStage] = useState('checking'); // 'checking' | 'set' | 'invalid' | 'retry'
  const viaServer = useRef(false);
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [loading, setLoading] = useState(false);
  const [passwordSet, setPasswordSet] = useState(false);

  const check = useCallback(async (isCancelled = () => false) => {
    setStage('checking');
    const source = await probeSession();
    if (isCancelled()) return;
    viaServer.current = source === 'server';
    if (source === 'browser') reportEvent('session_browser');
    if (source === 'server') reportEvent('session_server_only');
    setStage(source === 'browser' || source === 'server' ? 'set' : source === 'none' ? 'invalid' : 'retry');
  }, []);

  useEffect(() => {
    let cancelled = false;
    check(() => cancelled);
    return () => { cancelled = true; };
  }, [check]);

  // true when the server recorded the acceptance (or there is no invite to accept); otherwise the error code.
  const accept = async () => {
    try {
      const res = await fetch('/api/invite/accept', { method: 'POST', credentials: 'same-origin' });
      const body = await res.json().catch(() => null);
      if (res.ok && body?.ok === true) return true;
      return body?.code || 'INVITE_UNAVAILABLE';
    } catch {
      return 'NETWORK_ERROR';
    }
  };

  const submit = async (e) => {
    e.preventDefault();
    setErr('');
    setMsg('');
    if (!passwordSet) {
      if (pw.length < MIN_PW) { setErr(t('passwordTooShort', { min: MIN_PW })); return; }
      if (pw !== pw2) { setErr(t('passwordMismatch')); return; }
    }
    setLoading(true);
    try {
      if (!passwordSet) {
        if (viaServer.current) {
          const res = await fetch('/api/auth/set-password', {
            method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw }),
          });
          const body = await res.json().catch(() => null);
          if (!res.ok || body?.ok !== true) { setErr(t(`errors.${STABLE_CODES.has(body?.code) ? body.code : 'auth_error'}`)); return; }
        } else {
          const { error } = await getBrowserSupabase().auth.updateUser({ password: pw });
          if (error) {
            const code = stableAuthErrorCode(error);
            reportEvent('update_failed', code);
            setErr(t(`errors.${code}`));
            return;
          }
          reportEvent('update_ok');
        }
        setPasswordSet(true);
      }
      const accepted = await accept();
      if (accepted !== true) {
        setErr(t(accepted === 'INVITE_REVOKED' ? 'inviteAcceptRevoked' : 'inviteAcceptFailed'));
        return;
      }
      setMsg(t('setPasswordDone'));
      setTimeout(() => { window.location.href = '/'; }, 800);
    } catch (error) {
      setErr(t(`errors.${stableAuthErrorCode(error)}`));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={AUTH_S.wrap}>
      <div style={AUTH_S.glow} />
      <div style={AUTH_S.card}>
        <img src="/avatars/osborn.png" alt="OSBORN" style={AUTH_S.logo} />
        <h1 style={AUTH_S.title}>{t('setPasswordTitle')}</h1>
        <p style={AUTH_S.subtitle}>{t('setPasswordSubtitle')}</p>
        {stage === 'invalid' && (
          <>
            <p style={AUTH_S.err}>{t('inviteLinkInvalid')}</p>
            <p style={{ ...AUTH_S.footer, lineHeight: 1.6 }}>
              {t('inviteUseForgotPassword')} <a href="/auth/reset" style={AUTH_S.link}>{t('forgotPassword')}</a>
            </p>
          </>
        )}
        {stage === 'retry' && (
          <>
            <p style={AUTH_S.err}>{t('inviteCheckFailed')}</p>
            <button type="button" data-retry-check onClick={() => check()} style={AUTH_S.primaryBtn(false)}>{t('inviteAcceptRetry')}</button>
          </>
        )}
        {stage === 'set' && (
          <form onSubmit={submit}>
            {!passwordSet && <>
            <label style={AUTH_S.label}>{t('newPasswordWithMin', { min: MIN_PW })}</label>
            <input
              type="password"
              placeholder={t('newPasswordPlaceholder')}
              value={pw}
              onChange={(e) => setPw(e.target.value)}
              autoFocus
              autoComplete="new-password"
              style={AUTH_S.input}
              onFocus={onInputFocus}
              onBlur={onInputBlur}
            />
            <label style={AUTH_S.label}>{t('confirmNewPassword')}</label>
            <input
              type="password"
              placeholder={t('retypePlaceholder')}
              value={pw2}
              onChange={(e) => setPw2(e.target.value)}
              autoComplete="new-password"
              style={AUTH_S.input}
              onFocus={onInputFocus}
              onBlur={onInputBlur}
            />
            </>}
            {err && <p style={AUTH_S.err}>{err}</p>}
            {msg && <p style={AUTH_S.ok}>{msg}</p>}
            <button type="submit" disabled={loading || (!passwordSet && (!pw || !pw2))} style={AUTH_S.primaryBtn(loading || (!passwordSet && (!pw || !pw2)))}>
              {loading ? t('submitting') : t(passwordSet ? 'inviteAcceptRetry' : 'setPassword')}
            </button>
          </form>
        )}
        <p style={AUTH_S.footer}>
          <a href="/login" style={AUTH_S.link}>{t('backToSignIn')}</a>
        </p>
      </div>
    </div>
  );
}

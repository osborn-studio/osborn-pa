'use client';
// app/auth/set-password/page.js — the invitee's first stop (second-user design §4.1). /auth/callback has
// verified the invite link (verifyOtp type=invite) and established a session; here the invitee chooses a
// password (same rules as the reset page's "set" stage), then the server marks the invite accepted
// (POST /api/invite/accept, idempotent) and the app opens only once that succeeded; a failed accept shows a
// retryable error and the button retries the accept alone (the password is already set). The database
// also reconciles acceptance on its own (admin list / resend / revoke), so this call is not the only path. Without a session the link was invalid or has
// expired: the page says so and points back to the administrator.
import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { stableAuthErrorCode } from '../../../lib/auth/errors';
import { getBrowserSupabase } from '../../../lib/supabase/client';
import { AUTH_S, onInputFocus, onInputBlur } from '../../auth-ui';

const MIN_PW = 8;

export default function SetPasswordPage() {
  const t = useTranslations('auth');
  const [stage, setStage] = useState('checking'); // 'checking' | 'set' | 'invalid'
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [loading, setLoading] = useState(false);
  const [passwordSet, setPasswordSet] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { data } = await getBrowserSupabase().auth.getSession();
        if (!cancelled) setStage(data?.session ? 'set' : 'invalid');
      } catch {
        if (!cancelled) setStage('invalid');
      }
    })();
    return () => { cancelled = true; };
  }, []);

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
        const { error } = await getBrowserSupabase().auth.updateUser({ password: pw });
        if (error) { setErr(t(`errors.${stableAuthErrorCode(error)}`)); return; }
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
        {stage === 'invalid' && <p style={AUTH_S.err}>{t('inviteLinkInvalid')}</p>}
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

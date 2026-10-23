'use client';
// app/auth/reset/page.js — password reset, two stages (design doc 37).
//
//   Stage "request": user enters email → resetPasswordForEmail() →
//     Supabase emails a recovery link pointing at
//     /auth/callback?next=/auth/reset%3Fstage=set
//   Stage "set": user arrived via the recovery link (now holds a
//     recovery session) → updateUser({ password }).
//
// i18n via next-intl (blueprint v2 PR8) — all copy lives in messages/.

import { useState, useEffect } from 'react';
import { useTranslations } from 'next-intl';
import {
  EMAIL_REQUEST_COOLDOWN_MS,
  emailCooldownStorageKey,
  remainingEmailCooldownSeconds,
} from '../../../lib/auth/email-cooldown';
import { stableAuthErrorCode } from '../../../lib/auth/errors';
import { authCallbackUrl } from '../../../lib/auth/redirects';
import { getBrowserSupabase } from '../../../lib/supabase/client';
import { AUTH_S, onInputFocus, onInputBlur } from '../../auth-ui';

const MIN_PW = 8;

export default function ResetPage() {
  const t = useTranslations('auth');
  const [stage, setStage] = useState('request'); // 'request' | 'set'
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [loading, setLoading] = useState(false);
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [now, setNow] = useState(0);
  const cooldownSeconds = remainingEmailCooldownSeconds(cooldownUntil, now);

  // Decide initial stage: explicit ?stage=set, or an active recovery
  // session that Supabase established from the email link.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('stage') === 'set') {
      setStage('set');
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const supabase = getBrowserSupabase();
        const { data } = await supabase.auth.getSession();
        if (!cancelled && data?.session) setStage('set');
      } catch {
        /* stay on request */
      }
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const stored = Number(localStorage.getItem(emailCooldownStorageKey('recovery')) || 0);
    setCooldownUntil(stored);
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);

  const startRecoveryCooldown = () => {
    const until = Date.now() + EMAIL_REQUEST_COOLDOWN_MS;
    localStorage.setItem(emailCooldownStorageKey('recovery'), String(until));
    setCooldownUntil(until);
    setNow(Date.now());
  };

  const sendReset = async (e) => {
    e.preventDefault();
    setErr('');
    setMsg('');
    if (!email.includes('@')) { setErr(t('invalidEmail')); return; }
    if (cooldownSeconds > 0) return;
    setLoading(true);
    try {
      const supabase = getBrowserSupabase();
      const origin = window.location.origin;
      const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: authCallbackUrl(origin, '/auth/reset?stage=set'),
      });
      if (error) { setErr(t(`errors.${stableAuthErrorCode(error)}`)); return; }
      startRecoveryCooldown();
      setMsg(t('resetLinkSent'));
    } catch (error) {
      setErr(t(`errors.${stableAuthErrorCode(error)}`));
    } finally {
      setLoading(false);
    }
  };

  const setNewPassword = async (e) => {
    e.preventDefault();
    setErr('');
    setMsg('');
    if (pw.length < MIN_PW) { setErr(t('passwordTooShort', { min: MIN_PW })); return; }
    if (pw !== pw2) { setErr(t('passwordMismatch')); return; }
    setLoading(true);
    try {
      const supabase = getBrowserSupabase();
      const { error } = await supabase.auth.updateUser({ password: pw });
      if (error) { setErr(t(`errors.${stableAuthErrorCode(error)}`)); return; }
      // An invitee who reached this screen through a recovery link (resend after the invite link was used)
      // has now chosen a password: report it, as /auth/set-password does (second-user §4.1 step 4). Accounts
      // without an invite get {status:'none'}; a failure here must not hide a successful password change.
      try { await fetch('/api/invite/accept', { method: 'POST', credentials: 'same-origin' }); } catch { /* best effort */ }
      setMsg(t('resetSuccess'));
      setTimeout(() => { window.location.href = '/login'; }, 1500);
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
        <h1 style={AUTH_S.title}>{stage === 'set' ? t('setNewPasswordTitle') : t('resetTitle')}</h1>
        <p style={AUTH_S.subtitle}>{stage === 'set' ? t('setNewPasswordSubtitle') : t('resetSubtitle')}</p>

        {stage === 'request' ? (
          <form onSubmit={sendReset}>
            <label style={AUTH_S.label}>{t('email')}</label>
            <input
              type="email"
              placeholder={t('emailPlaceholder')}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoFocus
              autoComplete="email"
              style={AUTH_S.input}
              onFocus={onInputFocus}
              onBlur={onInputBlur}
            />
            {err && <p style={AUTH_S.err}>{err}</p>}
            {msg && <p style={AUTH_S.ok}>{msg}</p>}
            <button
              type="submit"
              disabled={loading || !email || cooldownSeconds > 0}
              style={AUTH_S.primaryBtn(loading || !email || cooldownSeconds > 0)}
            >
              {loading
                ? t('sending')
                : cooldownSeconds > 0
                  ? t('resendIn', { seconds: cooldownSeconds })
                  : t('sendResetLink')}
            </button>
          </form>
        ) : (
          <form onSubmit={setNewPassword}>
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
            {err && <p style={AUTH_S.err}>{err}</p>}
            {msg && <p style={AUTH_S.ok}>{msg}</p>}
            <button type="submit" disabled={loading || !pw || !pw2} style={AUTH_S.primaryBtn(loading || !pw || !pw2)}>
              {loading ? t('submitting') : t('resetPassword')}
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

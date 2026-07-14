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

  const sendReset = async (e) => {
    e.preventDefault();
    setErr('');
    setMsg('');
    if (!email.includes('@')) { setErr(t('invalidEmail')); return; }
    setLoading(true);
    try {
      const supabase = getBrowserSupabase();
      const origin = window.location.origin;
      const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: `${origin}/auth/callback?next=${encodeURIComponent('/auth/reset?stage=set')}`,
      });
      if (error) { setErr(error.message || t('sendFailed')); return; }
      setMsg(t('resetLinkSent'));
    } catch (e2) {
      setErr(e2?.message || t('connectionFailed'));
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
      if (error) { setErr(error.message || t('resetFailed')); return; }
      setMsg(t('resetSuccess'));
      setTimeout(() => { window.location.href = '/login'; }, 1500);
    } catch (e2) {
      setErr(e2?.message || t('connectionFailed'));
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
            <button type="submit" disabled={loading || !email} style={AUTH_S.primaryBtn(loading || !email)}>
              {loading ? t('sending') : t('sendResetLink')}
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

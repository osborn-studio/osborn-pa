'use client';
// app/register/page.js — email + password registration via Supabase Auth
// (design doc 37, Phase 1). On submit, Supabase sends a confirmation
// email; the user clicks it → /auth/callback → session → /.
// i18n via next-intl (blueprint v2 PR8) — all copy lives in messages/.

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { getBrowserSupabase } from '../../lib/supabase/client';
import { AUTH_S, onInputFocus, onInputBlur } from '../auth-ui';

const MIN_PW = 8;

export default function RegisterPage() {
  const t = useTranslations('auth');
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [err, setErr] = useState('');
  const [done, setDone] = useState(false);
  const [loading, setLoading] = useState(false);

  const validate = () => {
    if (!email.includes('@')) return t('invalidEmail');
    if (pw.length < MIN_PW) return t('passwordTooShort', { min: MIN_PW });
    if (pw !== pw2) return t('passwordMismatch');
    return null;
  };

  const submit = async (e) => {
    e.preventDefault();
    setErr('');
    const v = validate();
    if (v) { setErr(v); return; }
    setLoading(true);
    try {
      const supabase = getBrowserSupabase();
      const origin = window.location.origin;
      const { data, error } = await supabase.auth.signUp({
        email: email.trim(),
        password: pw,
        options: { emailRedirectTo: `${origin}/auth/callback` },
      });
      if (error) {
        setErr(error.message || t('registerFailed'));
        return;
      }
      // If email confirmation is required, data.session is null and the
      // user must click the email link. If confirmation is disabled in
      // the Supabase project, a session is returned immediately.
      if (data?.session) {
        window.location.href = '/';
        return;
      }
      setDone(true);
    } catch (e2) {
      setErr(e2?.message || t('connectionFailed'));
    } finally {
      setLoading(false);
    }
  };

  if (done) {
    return (
      <div style={AUTH_S.wrap}>
        <div style={AUTH_S.glow} />
        <div style={AUTH_S.card}>
          <img src="/avatars/osborn.png" alt="OSBORN" style={AUTH_S.logo} />
          <h1 style={AUTH_S.title}>{t('checkInboxTitle')}</h1>
          <p style={AUTH_S.subtitle}>{t('checkInboxSubtitle')}</p>
          <p style={{ ...AUTH_S.footer, marginTop: 20, lineHeight: 1.6 }}>
            {t.rich('confirmationSent', {
              email,
              b: (chunks) => <b style={{ color: 'var(--text)' }}>{chunks}</b>,
            })}
          </p>
          <p style={AUTH_S.footer}>
            <a href="/login" style={AUTH_S.link}>{t('backToSignIn')}</a>
          </p>
        </div>
      </div>
    );
  }

  return (
    <div style={AUTH_S.wrap}>
      <div style={AUTH_S.glow} />
      <div style={AUTH_S.card}>
        <img src="/avatars/osborn.png" alt="OSBORN" style={AUTH_S.logo} />
        <h1 style={AUTH_S.title}>{t('registerTitle')}</h1>
        <p style={AUTH_S.subtitle}>{t('registerSubtitle')}</p>

        <form onSubmit={submit}>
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
          <label style={AUTH_S.label}>{t('passwordWithMin', { min: MIN_PW })}</label>
          <input
            type="password"
            placeholder={t('setPasswordPlaceholder')}
            value={pw}
            onChange={(e) => setPw(e.target.value)}
            autoComplete="new-password"
            style={AUTH_S.input}
            onFocus={onInputFocus}
            onBlur={onInputBlur}
          />
          <label style={AUTH_S.label}>{t('confirmPassword')}</label>
          <input
            type="password"
            placeholder={t('confirmPasswordPlaceholder')}
            value={pw2}
            onChange={(e) => setPw2(e.target.value)}
            autoComplete="new-password"
            style={AUTH_S.input}
            onFocus={onInputFocus}
            onBlur={onInputBlur}
          />
          {err && <p style={AUTH_S.err}>{err}</p>}
          <button type="submit" disabled={loading || !email || !pw || !pw2} style={AUTH_S.primaryBtn(loading || !email || !pw || !pw2)}>
            {loading ? t('registering') : t('register')}
          </button>
        </form>

        <p style={AUTH_S.footer}>
          {t('hasAccount')}<a href="/login" style={AUTH_S.link}>{t('signIn')}</a>
        </p>
      </div>
    </div>
  );
}

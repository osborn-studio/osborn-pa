'use client';
// app/login/page.js — email + password login via Supabase Auth
// (design doc 37, Phase 1). Replaces the single shared-password gate.
// i18n via next-intl (blueprint v2 PR8) — all copy lives in messages/.

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { getBrowserSupabase } from '../../lib/supabase/client';
import { AUTH_S, onInputFocus, onInputBlur } from '../auth-ui';

export default function LoginPage() {
  const t = useTranslations('auth');
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const router = useRouter();

  const submit = async (e) => {
    e.preventDefault();
    setErr('');
    setLoading(true);
    try {
      const supabase = getBrowserSupabase();
      const { error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password: pw,
      });
      if (error) {
        setErr(
          error.message === 'Invalid login credentials'
            ? t('invalidCredentials')
            : error.message === 'Email not confirmed'
              ? t('emailNotConfirmed')
              : error.message || t('signInFailed'),
        );
        return;
      }
      router.push('/');
      router.refresh();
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
        <h1 style={AUTH_S.title}>{t('appName')}</h1>
        <p style={AUTH_S.subtitle}>{t('signInSubtitle')}</p>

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
          <label style={AUTH_S.label}>{t('password')}</label>
          <input
            type="password"
            placeholder={t('passwordPlaceholder')}
            value={pw}
            onChange={(e) => setPw(e.target.value)}
            autoComplete="current-password"
            style={AUTH_S.input}
            onFocus={onInputFocus}
            onBlur={onInputBlur}
          />
          {err && <p style={AUTH_S.err}>{err}</p>}
          <button type="submit" disabled={loading || !email || !pw} style={AUTH_S.primaryBtn(loading || !email || !pw)}>
            {loading ? t('signingIn') : t('signIn')}
          </button>
        </form>

        <p style={AUTH_S.footer}>
          {t('noAccount')}<a href="/register" style={AUTH_S.link}>{t('register')}</a>
          <span style={{ margin: '0 8px', opacity: 0.4 }}>·</span>
          <a href="/auth/reset" style={AUTH_S.link}>{t('forgotPassword')}</a>
        </p>
      </div>
    </div>
  );
}

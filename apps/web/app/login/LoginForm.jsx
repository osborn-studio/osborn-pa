'use client';
// app/login/LoginForm.jsx — email + password login via Supabase Auth
// (design doc 37, Phase 1). Replaces the single shared-password gate.
// Rendered by app/login/page.js, which decides server-side whether OAuth buttons
// may appear (OAUTH_PROVIDERS_ENABLED=true; second-user design §4.1).
// i18n via next-intl (blueprint v2 PR8) — all copy lives in messages/.

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import OAuthProviderButtons from '../../components/OAuthProviderButtons';
import { stableAuthErrorCode } from '../../lib/auth/errors';
import { safeNextPath } from '../../lib/auth/redirects';
import { getBrowserSupabase } from '../../lib/supabase/client';
import { AUTH_S, onInputFocus, onInputBlur } from '../auth-ui';

export default function LoginForm({ oauthEnabled = false }) {
  const t = useTranslations('auth');
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const router = useRouter();

  useEffect(() => {
    const searchParams = new URLSearchParams(window.location.search);
    if (searchParams.get('error')) setErr(t('errors.auth_error'));
  }, [t]);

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
        setErr(t(`errors.${stableAuthErrorCode(error)}`));
        return;
      }
      const next = safeNextPath(
        new URLSearchParams(window.location.search).get('next'),
        '/',
      );
      router.push(next);
      router.refresh();
    } catch (e2) {
      setErr(t(`errors.${stableAuthErrorCode(e2)}`));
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

        <OAuthProviderButtons enabled={oauthEnabled} onError={setErr} />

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

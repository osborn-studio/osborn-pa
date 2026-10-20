'use client';
// app/register/RegisterForm.jsx — email + password registration via Supabase Auth
// (design doc 37, Phase 1). On submit, Supabase sends a confirmation
// email; the user clicks it → /auth/callback → session → /.
// i18n via next-intl (blueprint v2 PR8) — all copy lives in messages/.
// Rendered by app/register/page.js only when SIGNUPS_ENABLED=true (public sign-up is
// otherwise closed: second-user design §4.1 invites accounts instead).

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import OAuthProviderButtons from '../../components/OAuthProviderButtons';
import {
  EMAIL_REQUEST_COOLDOWN_MS,
  emailCooldownStorageKey,
  remainingEmailCooldownSeconds,
} from '../../lib/auth/email-cooldown';
import { stableAuthErrorCode } from '../../lib/auth/errors';
import { authCallbackUrl } from '../../lib/auth/redirects';
import { getBrowserSupabase } from '../../lib/supabase/client';
import { AUTH_S, onInputFocus, onInputBlur } from '../auth-ui';

const MIN_PW = 8;

export default function RegisterForm({ oauthEnabled = false }) {
  const t = useTranslations('auth');
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [err, setErr] = useState('');
  const [done, setDone] = useState(false);
  const [loading, setLoading] = useState(false);
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const [now, setNow] = useState(0);
  const cooldownSeconds = remainingEmailCooldownSeconds(cooldownUntil, now);

  useEffect(() => {
    const stored = Number(localStorage.getItem(emailCooldownStorageKey('signup')) || 0);
    setCooldownUntil(stored);
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);

  const startCooldown = () => {
    const until = Date.now() + EMAIL_REQUEST_COOLDOWN_MS;
    localStorage.setItem(emailCooldownStorageKey('signup'), String(until));
    setCooldownUntil(until);
    setNow(Date.now());
  };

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
        options: { emailRedirectTo: authCallbackUrl(origin, '/') },
      });
      if (error) {
        setErr(t(`errors.${stableAuthErrorCode(error)}`));
        return;
      }
      startCooldown();
      // If email confirmation is required, data.session is null and the
      // user must click the email link. If confirmation is disabled in
      // the Supabase project, a session is returned immediately.
      if (data?.session) {
        window.location.href = '/';
        return;
      }
      setDone(true);
    } catch (e2) {
      setErr(t(`errors.${stableAuthErrorCode(e2)}`));
    } finally {
      setLoading(false);
    }
  };

  const resendConfirmation = async () => {
    if (!email || cooldownSeconds > 0 || loading) return;
    setErr('');
    setLoading(true);
    try {
      const supabase = getBrowserSupabase();
      const { error } = await supabase.auth.resend({
        type: 'signup',
        email: email.trim(),
        options: { emailRedirectTo: authCallbackUrl(window.location.origin, '/') },
      });
      if (error) {
        setErr(t(`errors.${stableAuthErrorCode(error)}`));
        return;
      }
      startCooldown();
    } catch (error) {
      setErr(t(`errors.${stableAuthErrorCode(error)}`));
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
          {err && <p style={AUTH_S.err}>{err}</p>}
          <button
            type="button"
            onClick={resendConfirmation}
            disabled={loading || cooldownSeconds > 0}
            style={AUTH_S.primaryBtn(loading || cooldownSeconds > 0)}
          >
            {loading
              ? t('sending')
              : cooldownSeconds > 0
                ? t('resendIn', { seconds: cooldownSeconds })
                : t('resendConfirmation')}
          </button>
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

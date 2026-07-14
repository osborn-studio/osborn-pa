'use client';
// app/settings/account/page.js — user account settings (design doc 37).
// Change email, change password, language, sign out. Requires an active
// session (middleware enforces it).
// i18n via next-intl (blueprint v2 PR8) — all copy lives in messages/.

import { useState, useEffect } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { getBrowserSupabase } from '../../../lib/supabase/client';
import { AUTH_S, onInputFocus, onInputBlur } from '../../auth-ui';

const MIN_PW = 8;

const LOCALES = [
  { value: 'zh-CN', label: '中文' },
  { value: 'en', label: 'English' },
];

function Section({ title, children }) {
  return (
    <div
      style={{
        background: 'var(--glass)',
        border: '1px solid var(--border-glow)',
        borderRadius: 'var(--radius-lg)',
        padding: '20px 22px',
        marginBottom: 16,
      }}
    >
      <h2 style={{ margin: '0 0 14px', fontSize: 14, fontWeight: 700, color: 'var(--text)' }}>{title}</h2>
      {children}
    </div>
  );
}

export default function AccountSettingsPage() {
  const t = useTranslations('settings');
  const ta = useTranslations('auth');
  const locale = useLocale();
  const [currentEmail, setCurrentEmail] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [emailMsg, setEmailMsg] = useState({ type: '', text: '' });
  const [pwMsg, setPwMsg] = useState({ type: '', text: '' });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const supabase = getBrowserSupabase();
        const { data } = await supabase.auth.getUser();
        if (data?.user?.email) setCurrentEmail(data.user.email);
      } catch {
        /* middleware will have redirected if unauthenticated */
      }
    })();
  }, []);

  const changeEmail = async (e) => {
    e.preventDefault();
    setEmailMsg({ type: '', text: '' });
    if (!newEmail.includes('@')) { setEmailMsg({ type: 'err', text: ta('invalidEmail') }); return; }
    if (newEmail.trim() === currentEmail) { setEmailMsg({ type: 'err', text: t('sameEmail') }); return; }
    setBusy(true);
    try {
      const supabase = getBrowserSupabase();
      const origin = window.location.origin;
      const { error } = await supabase.auth.updateUser(
        { email: newEmail.trim() },
        { emailRedirectTo: `${origin}/auth/callback` },
      );
      if (error) { setEmailMsg({ type: 'err', text: error.message || t('changeFailed') }); return; }
      setEmailMsg({
        type: 'ok',
        text: t('confirmationSentTo', { email: newEmail.trim() }),
      });
      setNewEmail('');
    } catch (e2) {
      setEmailMsg({ type: 'err', text: e2?.message || t('connectionFailed') });
    } finally {
      setBusy(false);
    }
  };

  const changePassword = async (e) => {
    e.preventDefault();
    setPwMsg({ type: '', text: '' });
    if (pw.length < MIN_PW) { setPwMsg({ type: 'err', text: ta('passwordTooShort', { min: MIN_PW }) }); return; }
    if (pw !== pw2) { setPwMsg({ type: 'err', text: ta('passwordMismatch') }); return; }
    setBusy(true);
    try {
      const supabase = getBrowserSupabase();
      const { error } = await supabase.auth.updateUser({ password: pw });
      if (error) { setPwMsg({ type: 'err', text: error.message || t('changeFailed') }); return; }
      setPwMsg({ type: 'ok', text: t('passwordUpdated') });
      setPw('');
      setPw2('');
    } catch (e2) {
      setPwMsg({ type: 'err', text: e2?.message || t('connectionFailed') });
    } finally {
      setBusy(false);
    }
  };

  const changeLocale = (next) => {
    if (!next || next === locale) return;
    // Cookie-based locale (i18n/request.js) — one year, whole site.
    document.cookie = `NEXT_LOCALE=${next}; path=/; max-age=31536000; samesite=lax`;
    window.location.reload();
  };

  const signOut = async () => {
    try {
      const supabase = getBrowserSupabase();
      await supabase.auth.signOut();
    } catch {
      /* ignore */
    }
    window.location.href = '/login';
  };

  return (
    <div style={{ minHeight: '100dvh', background: 'var(--bg-0)', fontFamily: 'var(--font-body)', padding: '24px 16px' }}>
      <div style={{ maxWidth: 480, margin: '0 auto' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 20 }}>
          <a href="/" style={{ ...AUTH_S.link, fontSize: 13 }}>{t('back')}</a>
          <h1 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: 'var(--text)' }}>{t('accountTitle')}</h1>
        </div>

        <Section title={t('currentAccount')}>
          <p style={{ margin: 0, fontSize: 13, color: 'var(--text-dim)' }}>
            {t('emailLabel')}<b style={{ color: 'var(--text)' }}>{currentEmail || '…'}</b>
          </p>
        </Section>

        <Section title={t('language')}>
          <div style={{ display: 'flex', gap: 8 }}>
            {LOCALES.map((l) => (
              <button
                key={l.value}
                type="button"
                onClick={() => changeLocale(l.value)}
                style={{
                  padding: '8px 16px',
                  borderRadius: 'var(--radius-md)',
                  border: `1px solid ${l.value === locale ? 'var(--border-glow)' : 'rgba(255,255,255,0.1)'}`,
                  background: l.value === locale ? 'var(--glass)' : 'transparent',
                  color: l.value === locale ? 'var(--text)' : 'var(--text-dim)',
                  fontSize: 13,
                  fontWeight: l.value === locale ? 700 : 500,
                  cursor: 'pointer',
                  fontFamily: 'var(--font-body)',
                }}
              >
                {l.label}
              </button>
            ))}
          </div>
          <p style={{ margin: '10px 0 0', fontSize: 12, color: 'var(--text-dim)' }}>{t('languageHint')}</p>
        </Section>

        <Section title={t('changeEmail')}>
          <form onSubmit={changeEmail}>
            <label style={AUTH_S.label}>{t('newEmail')}</label>
            <input
              type="email"
              placeholder={t('newEmailPlaceholder')}
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              autoComplete="email"
              style={AUTH_S.input}
              onFocus={onInputFocus}
              onBlur={onInputBlur}
            />
            {emailMsg.text && (
              <p style={emailMsg.type === 'ok' ? AUTH_S.ok : AUTH_S.err}>{emailMsg.text}</p>
            )}
            <button type="submit" disabled={busy || !newEmail} style={AUTH_S.primaryBtn(busy || !newEmail)}>
              {t('sendConfirmation')}
            </button>
          </form>
        </Section>

        <Section title={t('changePassword')}>
          <form onSubmit={changePassword}>
            <label style={AUTH_S.label}>{ta('newPasswordWithMin', { min: MIN_PW })}</label>
            <input
              type="password"
              placeholder={ta('newPasswordPlaceholder')}
              value={pw}
              onChange={(e) => setPw(e.target.value)}
              autoComplete="new-password"
              style={AUTH_S.input}
              onFocus={onInputFocus}
              onBlur={onInputBlur}
            />
            <label style={AUTH_S.label}>{ta('confirmNewPassword')}</label>
            <input
              type="password"
              placeholder={ta('retypePlaceholder')}
              value={pw2}
              onChange={(e) => setPw2(e.target.value)}
              autoComplete="new-password"
              style={AUTH_S.input}
              onFocus={onInputFocus}
              onBlur={onInputBlur}
            />
            {pwMsg.text && (
              <p style={pwMsg.type === 'ok' ? AUTH_S.ok : AUTH_S.err}>{pwMsg.text}</p>
            )}
            <button type="submit" disabled={busy || !pw || !pw2} style={AUTH_S.primaryBtn(busy || !pw || !pw2)}>
              {t('updatePassword')}
            </button>
          </form>
        </Section>

        <button
          type="button"
          onClick={signOut}
          style={{
            width: '100%',
            padding: '11px',
            background: 'rgba(232,93,93,0.08)',
            border: '1px solid rgba(232,93,93,0.25)',
            borderRadius: 'var(--radius-md)',
            color: 'var(--red)',
            fontSize: 13,
            fontWeight: 600,
            cursor: 'pointer',
            fontFamily: 'var(--font-body)',
          }}
        >
          {t('signOut')}
        </button>
      </div>
    </div>
  );
}

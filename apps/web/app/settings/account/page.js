'use client';
// app/settings/account/page.js — user account settings (design doc 37).
// Profile, login identities, email, password, and sign out. Requires an active
// session (middleware enforces it).
// i18n via next-intl (blueprint v2 PR8) — all copy lives in messages/.

import { useState, useEffect } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import AccountIdentitySettings from '../../../components/AccountIdentitySettings';
import { stableAuthErrorCode } from '../../../lib/auth/errors';
import { getBrowserSupabase } from '../../../lib/supabase/client';
import { signOutAndClear } from '../../../lib/local/session-scope';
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
  const [profile, setProfile] = useState({
    display_name: '',
    locale,
    timezone: '',
    plan: 'free',
  });
  const [profileMsg, setProfileMsg] = useState({ type: '', text: '' });
  const [emailMsg, setEmailMsg] = useState({ type: '', text: '' });
  const [pwMsg, setPwMsg] = useState({ type: '', text: '' });
  const [profileBusy, setProfileBusy] = useState(false);
  const [busy, setBusy] = useState(false);

  const authErrorText = (error) => ta(`errors.${stableAuthErrorCode(error)}`);

  useEffect(() => {
    (async () => {
      try {
        const supabase = getBrowserSupabase();
        const { data: userData, error: userError } = await supabase.auth.getUser();
        if (userError) throw userError;
        const user = userData?.user;
        if (!user) return;
        if (user.email) setCurrentEmail(user.email);

        const { data, error } = await supabase
          .from('profiles')
          .select('display_name, locale, timezone, plan')
          .eq('id', user.id)
          .maybeSingle();
        if (error || !data) throw error || new Error('profile not found');
        setProfile(data);
      } catch {
        setProfileMsg({ type: 'err', text: t('profileLoadFailed') });
      }
    })();
  }, [t]);

  const saveProfile = async (e) => {
    e.preventDefault();
    setProfileMsg({ type: '', text: '' });
    const displayName = profile.display_name.trim();
    const timezone = profile.timezone.trim();
    if (displayName.length > 80) {
      setProfileMsg({ type: 'err', text: t('displayNameTooLong') });
      return;
    }
    if (!timezone) {
      setProfileMsg({ type: 'err', text: t('timezoneRequired') });
      return;
    }
    setProfileBusy(true);
    try {
      const supabase = getBrowserSupabase();
      const { data, error } = await supabase.rpc('update_own_profile', {
        p_display_name: displayName,
        p_locale: profile.locale,
        p_timezone: timezone,
      });
      if (error) throw error;
      const savedProfile = Array.isArray(data) ? data[0] : data;
      if (savedProfile) setProfile(savedProfile);
      document.cookie = `NEXT_LOCALE=${profile.locale}; path=/; max-age=31536000; samesite=lax`;
      if (profile.locale !== locale) {
        window.location.reload();
        return;
      }
      setProfileMsg({ type: 'ok', text: t('profileSaved') });
    } catch {
      setProfileMsg({ type: 'err', text: t('profileSaveFailed') });
    } finally {
      setProfileBusy(false);
    }
  };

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
      if (error) { setEmailMsg({ type: 'err', text: authErrorText(error) }); return; }
      setEmailMsg({
        type: 'ok',
        text: t('confirmationSentTo', { email: newEmail.trim() }),
      });
      setNewEmail('');
    } catch (error) {
      setEmailMsg({ type: 'err', text: authErrorText(error) });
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
      if (error) { setPwMsg({ type: 'err', text: authErrorText(error) }); return; }
      setPwMsg({ type: 'ok', text: t('passwordUpdated') });
      setPw('');
      setPw2('');
    } catch (error) {
      setPwMsg({ type: 'err', text: authErrorText(error) });
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    // Clears this user's browser caches and in-memory scope first; pending offline
    // mutations stay in their own namespace until the same user signs in again (§3.7).
    try {
      await signOutAndClear({ auth: getBrowserSupabase().auth });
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
          <p style={{ margin: '0 0 7px', fontSize: 13, color: 'var(--text-dim)' }}>
            {t('emailLabel')}<b style={{ color: 'var(--text)' }}>{currentEmail || '…'}</b>
          </p>
          <p style={{ margin: 0, fontSize: 13, color: 'var(--text-dim)' }}>
            {t('readOnlyPlan')}<b style={{ color: 'var(--text)' }}>
              {t(profile.plan === 'pro' ? 'planPro' : 'planFree')}
            </b>
          </p>
        </Section>

        <Section title={t('profile')}>
          <form onSubmit={saveProfile}>
            <label style={AUTH_S.label}>{t('displayName')}</label>
            <input
              type="text"
              value={profile.display_name || ''}
              onChange={(e) => setProfile((current) => ({ ...current, display_name: e.target.value }))}
              maxLength={80}
              autoComplete="name"
              style={AUTH_S.input}
              onFocus={onInputFocus}
              onBlur={onInputBlur}
            />
            <label style={AUTH_S.label}>{t('timezone')}</label>
            <input
              type="text"
              value={profile.timezone || ''}
              onChange={(e) => setProfile((current) => ({ ...current, timezone: e.target.value }))}
              placeholder="America/Los_Angeles"
              autoComplete="off"
              style={AUTH_S.input}
              onFocus={onInputFocus}
              onBlur={onInputBlur}
            />
            <label style={AUTH_S.label}>{t('language')}</label>
            <select
              value={profile.locale}
              onChange={(e) => setProfile((current) => ({ ...current, locale: e.target.value }))}
              style={{ ...AUTH_S.input, appearance: 'auto' }}
            >
              {LOCALES.map((item) => (
                <option key={item.value} value={item.value}>{item.label}</option>
              ))}
            </select>
            <p style={{ margin: '-2px 0 10px', fontSize: 12, color: 'var(--text-dim)' }}>{t('languageHint')}</p>
            {profileMsg.text && (
              <p style={profileMsg.type === 'ok' ? AUTH_S.ok : AUTH_S.err}>{profileMsg.text}</p>
            )}
            <button type="submit" disabled={profileBusy} style={AUTH_S.primaryBtn(profileBusy)}>
              {profileBusy ? t('savingProfile') : t('saveProfile')}
            </button>
          </form>
        </Section>

        <Section title={t('signInMethods')}>
          <AccountIdentitySettings />
        </Section>

        <Section title={t('channels')}>
          <p style={{ margin: '0 0 10px', fontSize: 13, color: 'var(--text-dim)' }}>{t('channelsHint')}</p>
          <a href="/settings/channels" style={{ ...AUTH_S.link, fontSize: 13 }}>{t('manageChannels')}</a>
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

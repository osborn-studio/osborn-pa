'use client';
// app/settings/account/page.js — "账号与安全" sub-page of the settings hub (design doc 37; hub design
// 2026-10-18 §2). Current account, profile + language (#profile), and sign-in methods + email +
// password (#security). Channel bindings and sign-out live on /settings now. Requires an active
// session (middleware enforces it).
// i18n via next-intl (blueprint v2 PR8) — all copy lives in messages/.

import { useState, useEffect } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import AccountIdentitySettings from '../../../components/AccountIdentitySettings';
import { stableAuthErrorCode } from '../../../lib/auth/errors';
import { getBrowserSupabase } from '../../../lib/supabase/client';
import { SettingsShell, SettingsPageHeader } from '../../../components/settings/shell/index.jsx';
import { AUTH_S, onInputFocus, onInputBlur } from '../../auth-ui';

const MIN_PW = 8;
const MAX_PW = 72; // the forced-change route's bound (bcrypt); the same limit is checked here first

const LOCALES = [
  { value: 'zh-CN', label: '中文' },
  { value: 'en', label: 'English' },
];

function Section({ id, title, children }) {
  return (
    <div
      id={id}
      style={{
        scrollMarginTop: 16,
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
  // W1: an admin issued a temporary password → app_metadata.password_change_required (docs/superpowers/specs/2026-10-23-admin-temp-password-design.md).
  const [forced, setForced] = useState(false);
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
        if (user.app_metadata?.password_change_required === true) setForced(true);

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
      // The path is decided by GoTrue's current value at submit time, not by the URL or page-load state: another
      // tab may have finished the change, or a response may have been lost.
      const { data: live, error: liveError } = await supabase.auth.getUser();
      // No verified user means we cannot tell which path applies: stop instead of guessing "not flagged".
      if (liveError || !live?.user) { setPwMsg({ type: 'err', text: t('passwordChangeFailed') }); return; }
      if (live.user.app_metadata?.password_change_required === true) {
        await forcedChange(supabase);
        return;
      }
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

  // The server changes the password and clears the flag in one write (POST /api/account/password); then the
  // session is refreshed so its token no longer carries the flag, and the app opens.
  const forcedChange = async (supabase) => {
    if (pw.length > MAX_PW) { setPwMsg({ type: 'err', text: t('passwordChangeTooLong', { max: MAX_PW }) }); return; }
    let code = 'FAILED';
    try {
      const res = await fetch('/api/account/password', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password: pw }),
      });
      const body = await res.json().catch(() => null);
      code = res.ok && body?.ok === true ? 'OK' : (body?.code || 'FAILED');
    } catch {
      code = 'NETWORK_ERROR';
    }
    if (code !== 'OK' && code !== 'PASSWORD_CHANGE_NOT_REQUIRED') {
      const key = code === 'PASSWORD_UNCHANGED' ? 'passwordChangeUnchanged' : code === 'PASSWORD_REJECTED' ? 'passwordChangeRejected' : 'passwordChangeFailed';
      setPwMsg({ type: 'err', text: t(key) });
      return;
    }
    setPw('');
    setPw2('');
    setForced(false);
    setPwMsg({ type: 'ok', text: t('passwordChangeDone') });
    let refreshed = true;
    try {
      const { error } = await supabase.auth.refreshSession();
      refreshed = !error;
    } catch {
      refreshed = false;
    }
    window.location.assign(refreshed ? '/' : '/login');
  };

  return (
    <SettingsShell>
        <SettingsPageHeader title={t('accountTitle')} group={t('groupAccount')} hubLabel={t('hubTitle')} backLabel={t('backToSettings')} />

        {forced && (
          <div role="alert" data-password-change-required style={{ marginBottom: 16, padding: '14px 18px', borderRadius: 'var(--radius-lg)', border: '1px solid var(--border-glow)', background: 'var(--glass)' }}>
            <b style={{ display: 'block', marginBottom: 4, color: 'var(--text)' }}>{t('passwordChangeRequiredTitle')}</b>
            <span style={{ fontSize: 13, color: 'var(--text-dim)' }}>{t('passwordChangeRequiredBody')}</span>
          </div>
        )}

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

        <Section id="profile" title={t('profile')}>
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

        {/* #security groups sign-in methods, email and password as one anchor target for the hub row. */}
        <section id="security" aria-label={t('rowSecurity')} style={{ scrollMarginTop: 16 }}>
        <Section title={t('signInMethods')}>
          <AccountIdentitySettings />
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
        </section>
    </SettingsShell>
  );
}

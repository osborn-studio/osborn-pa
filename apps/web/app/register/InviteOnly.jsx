'use client';
// app/register/InviteOnly.jsx — what /register shows while public sign-up is closed (second-user design
// §4.1): registration is by invitation only. No form, no Supabase call.
import { useTranslations } from 'next-intl';
import { AUTH_S } from '../auth-ui';

export default function InviteOnly() {
  const t = useTranslations('auth');
  return (
    <div style={AUTH_S.wrap}>
      <div style={AUTH_S.glow} />
      <div style={AUTH_S.card}>
        <img src="/avatars/osborn.png" alt="OSBORN" style={AUTH_S.logo} />
        <h1 style={AUTH_S.title}>{t('inviteOnlyTitle')}</h1>
        <p style={AUTH_S.subtitle}>{t('inviteOnlySubtitle')}</p>
        <p style={{ ...AUTH_S.footer, marginTop: 20, lineHeight: 1.6 }}>{t('inviteOnlyBody')}</p>
        <p style={AUTH_S.footer}>
          <a href="/login" style={AUTH_S.link}>{t('backToSignIn')}</a>
        </p>
      </div>
    </div>
  );
}

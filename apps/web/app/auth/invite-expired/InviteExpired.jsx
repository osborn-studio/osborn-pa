'use client';
// app/auth/invite-expired/InviteExpired.jsx — the invite recovery card (see page.js). `signedIn` comes from
// the server's getUser(); it only decides which next step is offered.
import { useTranslations } from 'next-intl';
import { AUTH_S } from '../../auth-ui';

export default function InviteExpired({ signedIn = false }) {
  const t = useTranslations('auth');
  return (
    <div style={AUTH_S.wrap}>
      <div style={AUTH_S.glow} />
      <div style={AUTH_S.card}>
        <img src="/avatars/osborn.png" alt="OSBORN" style={AUTH_S.logo} />
        <h1 style={AUTH_S.title}>{t('inviteExpiredTitle')}</h1>
        <p style={AUTH_S.subtitle}>{t('inviteExpiredSubtitle')}</p>
        <p style={{ ...AUTH_S.footer, marginTop: 20, lineHeight: 1.6 }}>
          {t(signedIn ? 'inviteExpiredSignedInBody' : 'inviteExpiredBody')}
        </p>
        {signedIn && (
          <a href="/auth/set-password" style={{ ...AUTH_S.primaryBtn(false), display: 'block', textAlign: 'center', textDecoration: 'none', boxSizing: 'border-box' }}>
            {t('inviteContinueSetPassword')}
          </a>
        )}
        <p style={AUTH_S.footer}>
          <a href="/login" style={AUTH_S.link}>{t('backToSignIn')}</a>
        </p>
      </div>
    </div>
  );
}

'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { stableAuthErrorCode } from '../lib/auth/errors';
import { configuredOAuthProviders } from '../lib/auth/providers';
import { authCallbackUrl, safeNextPath } from '../lib/auth/redirects';
import { getBrowserSupabase } from '../lib/supabase/client';

const PROVIDERS = [
  { id: 'google', labelKey: 'providerGoogle' },
  { id: 'github', labelKey: 'providerGithub' },
  { id: 'apple', labelKey: 'providerApple' },
];

// Hidden unless the page passes enabled (server-side OAUTH_PROVIDERS_ENABLED=true, second-user design
// §4.1): an invite-only deployment must not offer a provider sign-in that would create an account.
export default function OAuthProviderButtons({ enabled = false, onError }) {
  if (enabled !== true) return null;
  return <ProviderButtons onError={onError} />;
}

function ProviderButtons({ onError }) {
  const t = useTranslations('auth');
  const [busyProvider, setBusyProvider] = useState('');
  const enabled = configuredOAuthProviders(
    process.env.NEXT_PUBLIC_AUTH_OAUTH_PROVIDERS,
  );
  const providers = PROVIDERS.filter(({ id }) => enabled.includes(id));

  if (providers.length === 0) return null;

  const signIn = async (provider) => {
    setBusyProvider(provider);
    try {
      const requestedNext = safeNextPath(
        new URLSearchParams(window.location.search).get('next'),
        '/',
      );
      const supabase = getBrowserSupabase();
      const { error } = await supabase.auth.signInWithOAuth({
        provider,
        options: {
          redirectTo: authCallbackUrl(window.location.origin, requestedNext),
        },
      });
      if (error) onError?.(t(`errors.${stableAuthErrorCode(error)}`));
    } catch (error) {
      onError?.(t(`errors.${stableAuthErrorCode(error)}`));
    } finally {
      setBusyProvider('');
    }
  };

  return (
    <div style={{ marginBottom: 14 }}>
      <div style={{ display: 'flex', gap: 8 }}>
        {providers.map(({ id, labelKey }) => (
          <button
            key={id}
            type="button"
            onClick={() => signIn(id)}
            disabled={Boolean(busyProvider)}
            style={{
              flex: 1,
              padding: '9px 8px',
              background: 'rgba(13,20,32,0.45)',
              border: '1px solid var(--border)',
              borderRadius: 'var(--radius-md)',
              color: 'var(--text)',
              cursor: busyProvider ? 'wait' : 'pointer',
              opacity: busyProvider && busyProvider !== id ? 0.55 : 1,
            }}
          >
            {busyProvider === id ? t('oauthConnecting') : t(labelKey)}
          </button>
        ))}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 14 }}>
        <span style={{ height: 1, flex: 1, background: 'var(--border)' }} />
        <span style={{ color: 'var(--text-dim)', fontSize: 11 }}>{t('orUseEmail')}</span>
        <span style={{ height: 1, flex: 1, background: 'var(--border)' }} />
      </div>
    </div>
  );
}

'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { stableAuthErrorCode } from '../lib/auth/errors';
import { configuredOAuthProviders } from '../lib/auth/providers';
import { authCallbackUrl } from '../lib/auth/redirects';
import { getBrowserSupabase } from '../lib/supabase/client';

const PROVIDER_LABEL_KEYS = {
  email: 'identityEmail',
  google: 'providerGoogle',
  github: 'providerGithub',
  apple: 'providerApple',
};

export default function AccountIdentitySettings() {
  const t = useTranslations('settings');
  const ta = useTranslations('auth');
  const [identities, setIdentities] = useState([]);
  const [busyProvider, setBusyProvider] = useState('');
  const [message, setMessage] = useState({ type: '', text: '' });
  const enabledProviders = configuredOAuthProviders(
    process.env.NEXT_PUBLIC_AUTH_OAUTH_PROVIDERS,
  );

  const refreshIdentities = async () => {
    const supabase = getBrowserSupabase();
    const { data, error } = await supabase.auth.getUser();
    if (error) throw error;
    setIdentities(data?.user?.identities || []);
  };

  useEffect(() => {
    refreshIdentities().catch(() => {
      setMessage({ type: 'err', text: t('identityLoadFailed') });
    });
  }, []); // Account page is remounted after an OAuth callback.

  const linkIdentity = async (provider) => {
    if (!enabledProviders.includes(provider)) return;
    setBusyProvider(provider);
    setMessage({ type: '', text: '' });
    try {
      const supabase = getBrowserSupabase();
      const { error } = await supabase.auth.linkIdentity({
        provider,
        options: {
          redirectTo: authCallbackUrl(window.location.origin, '/settings/account'),
        },
      });
      if (error) throw error;
    } catch (error) {
      setMessage({ type: 'err', text: ta(`errors.${stableAuthErrorCode(error)}`) });
      setBusyProvider('');
    }
  };

  const unlinkIdentity = async (identity) => {
    if (identities.length <= 1) {
      setMessage({ type: 'err', text: t('keepOneIdentity') });
      return;
    }
    setBusyProvider(identity.provider);
    setMessage({ type: '', text: '' });
    try {
      const supabase = getBrowserSupabase();
      const { error } = await supabase.auth.unlinkIdentity(identity);
      if (error) throw error;
      await refreshIdentities();
      setMessage({ type: 'ok', text: t('identityUnlinked') });
    } catch (error) {
      setMessage({ type: 'err', text: ta(`errors.${stableAuthErrorCode(error)}`) });
    } finally {
      setBusyProvider('');
    }
  };

  const linkedProviders = new Set(identities.map((identity) => identity.provider));
  const availableProviders = enabledProviders.filter((provider) => !linkedProviders.has(provider));

  return (
    <div>
      <p style={{ margin: '0 0 12px', color: 'var(--text-dim)', fontSize: 12 }}>
        {t('identityHint')}
      </p>
      <div style={{ display: 'grid', gap: 8 }}>
        {identities.map((identity) => (
          <div
            key={identity.identity_id}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              padding: '9px 10px',
              border: '1px solid var(--border)',
              borderRadius: 'var(--radius-md)',
            }}
          >
            <span style={{ color: 'var(--text)', fontSize: 13 }}>
              {PROVIDER_LABEL_KEYS[identity.provider]
                ? identity.provider === 'email'
                  ? t(PROVIDER_LABEL_KEYS[identity.provider])
                  : ta(PROVIDER_LABEL_KEYS[identity.provider])
                : identity.provider}
              <small style={{ marginLeft: 8, color: 'var(--text-dim)' }}>{t('identityLinked')}</small>
            </span>
            {identity.provider !== 'email' && (
              <button
                type="button"
                onClick={() => unlinkIdentity(identity)}
                disabled={Boolean(busyProvider)}
                style={{
                  padding: '5px 9px',
                  border: '1px solid rgba(232,93,93,0.25)',
                  borderRadius: 'var(--radius-sm)',
                  background: 'rgba(232,93,93,0.08)',
                  color: 'var(--red)',
                  cursor: busyProvider ? 'wait' : 'pointer',
                  fontSize: 12,
                }}
              >
                {t('unlinkIdentity')}
              </button>
            )}
          </div>
        ))}
      </div>

      {availableProviders.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 12 }}>
          {availableProviders.map((provider) => (
            <button
              key={provider}
              type="button"
              onClick={() => linkIdentity(provider)}
              disabled={Boolean(busyProvider)}
              style={{
                padding: '8px 12px',
                border: '1px solid var(--border-glow)',
                borderRadius: 'var(--radius-md)',
                background: 'var(--glass)',
                color: 'var(--text)',
                cursor: busyProvider ? 'wait' : 'pointer',
                fontSize: 12,
              }}
            >
              {t('linkIdentity', { provider: ta(PROVIDER_LABEL_KEYS[provider]) })}
            </button>
          ))}
        </div>
      )}

      {message.text && (
        <p style={{ margin: '10px 0 0', color: message.type === 'ok' ? 'var(--green)' : 'var(--red)', fontSize: 12 }}>
          {message.text}
        </p>
      )}
    </div>
  );
}

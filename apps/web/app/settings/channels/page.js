'use client';
// app/settings/channels/page.js — channel bindings (second-user design §3.4, P0-e).
// Starts the Telegram /link flow: channel_link_begin returns a one-time code (shown once, the
// server keeps only its hash, 10-minute expiry); the user sends `/link <code>` to the bot from a
// private chat, and the webhook completes the binding. Lists the current binding and lets the
// user remove it (channel_unbind). Requires an active session (proxy enforces it).
// i18n via next-intl — all copy lives in messages/.

import { useState, useEffect, useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { getBrowserSupabase } from '../../../lib/supabase/client';
import { AUTH_S } from '../../auth-ui';

const CHANNEL = 'telegram';
const POLL_MS = 4000;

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

export default function ChannelSettingsPage() {
  const t = useTranslations('settings');
  const [binding, setBinding] = useState(undefined); // undefined = loading, null = none
  const [link, setLink] = useState(null); // { command, expiresAt } shown once
  const [msg, setMsg] = useState({ type: '', text: '' });
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    try {
      const supabase = getBrowserSupabase();
      const { data, error } = await supabase.rpc('channel_binding_status', { p_channel: CHANNEL });
      if (error) throw error;
      const next = data && typeof data === 'object' ? data : null;
      setBinding(next);
      // The /link command was consumed in Telegram: drop the one-time code from the screen.
      if (next?.verified_at) setLink(null);
      return next;
    } catch {
      setBinding(null);
      setMsg({ type: 'err', text: t('channelLoadFailed') });
      return null;
    }
  }, [t]);

  useEffect(() => { load(); }, [load]);

  // The binding completes in Telegram, not on this page: while a code is pending, poll the status
  // every few seconds until it verifies or the code expires, and refresh whenever the tab regains
  // focus (the user comes back from Telegram).
  useEffect(() => {
    if (!link) return undefined;
    const expiresAt = link.expiresAt ? Date.parse(link.expiresAt) : NaN;
    const timer = setInterval(() => {
      if (Number.isFinite(expiresAt) && Date.now() > expiresAt) { setLink(null); return; }
      load();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [link, load]);

  useEffect(() => {
    const refresh = () => { if (document.visibilityState === 'visible') load(); };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [load]);

  const begin = async () => {
    setMsg({ type: '', text: '' });
    setCopied(false);
    setBusy(true);
    try {
      const supabase = getBrowserSupabase();
      const { data, error } = await supabase.rpc('channel_link_begin', { p_channel: CHANNEL });
      if (error || !data?.ok || typeof data.nonce !== 'string') throw error || new Error('link_begin_failed');
      setLink({ command: `/link ${data.nonce}`, expiresAt: data.expires_at });
    } catch {
      setMsg({ type: 'err', text: t('channelActionFailed') });
    } finally {
      setBusy(false);
    }
  };

  const unbind = async () => {
    setMsg({ type: '', text: '' });
    setBusy(true);
    try {
      const supabase = getBrowserSupabase();
      const { data, error } = await supabase.rpc('channel_unbind', { p_channel: CHANNEL });
      if (error || !data?.ok) throw error || new Error('unbind_failed');
      setLink(null);
      setBinding(null);
      setMsg({ type: 'ok', text: t('telegramUnbound') });
    } catch {
      setMsg({ type: 'err', text: t('channelActionFailed') });
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link.command);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const expiresText = link?.expiresAt ? new Date(link.expiresAt).toLocaleTimeString() : '';

  return (
    <div style={{ minHeight: '100dvh', background: 'var(--bg-0)', fontFamily: 'var(--font-body)', padding: '24px 16px' }}>
      <div style={{ maxWidth: 480, margin: '0 auto' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 20 }}>
          <a href="/settings/account" style={{ ...AUTH_S.link, fontSize: 13 }}>{t('back')}</a>
          <h1 style={{ margin: 0, fontSize: 18, fontWeight: 700, color: 'var(--text)' }}>{t('channelsTitle')}</h1>
        </div>

        <Section title={t('telegramBinding')}>
          <p style={{ margin: '0 0 12px', fontSize: 13, color: 'var(--text-dim)' }}>{t('telegramBindingHint')}</p>
          {binding === undefined ? (
            <p style={{ margin: 0, fontSize: 13, color: 'var(--text-dim)' }}>…</p>
          ) : binding ? (
            <>
              <p style={{ margin: '0 0 10px', fontSize: 13, color: 'var(--text-dim)' }}>
                {binding.verified_at ? t('telegramBound') : t('telegramUnverified')}
                {' '}
                <b style={{ color: 'var(--text)' }}>{binding.external_id}</b>
              </p>
              <button type="button" onClick={unbind} disabled={busy} style={AUTH_S.primaryBtn(busy)}>
                {t('unbindTelegram')}
              </button>
            </>
          ) : (
            <p style={{ margin: '0 0 10px', fontSize: 13, color: 'var(--text-dim)' }}>{t('telegramNotBound')}</p>
          )}

          {binding !== undefined && !binding?.verified_at && (
            <button type="button" onClick={begin} disabled={busy} style={{ ...AUTH_S.primaryBtn(busy), marginTop: binding ? 10 : 0 }}>
              {t('bindTelegram')}
            </button>
          )}

          {link && (
            <div style={{ marginTop: 14 }}>
              <p style={{ margin: '0 0 8px', fontSize: 13, color: 'var(--text)' }}>{t('linkInstructions')}</p>
              <code
                data-testid="link-command"
                style={{ display: 'block', padding: '10px 12px', background: 'var(--bg-1, rgba(0,0,0,0.2))', borderRadius: 'var(--radius-md)', fontSize: 13, wordBreak: 'break-all', color: 'var(--text)' }}
              >
                {link.command}
              </code>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 8 }}>
                <button type="button" onClick={copy} style={{ ...AUTH_S.primaryBtn(false), width: 'auto', padding: '8px 14px' }}>
                  {copied ? t('copied') : t('copyCommand')}
                </button>
                <span style={{ fontSize: 12, color: 'var(--text-dim)' }}>{t('linkExpires', { time: expiresText })}</span>
              </div>
              <p style={{ margin: '8px 0 0', fontSize: 12, color: 'var(--text-dim)' }}>{t('linkOnceHint')}</p>
            </div>
          )}

          {msg.text && <p style={msg.type === 'ok' ? AUTH_S.ok : AUTH_S.err}>{msg.text}</p>}
        </Section>
      </div>
    </div>
  );
}

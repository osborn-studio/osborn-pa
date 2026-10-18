'use client';
// components/settings/AccountSummary.jsx — identity card on the /settings hub (design 2026-10-18 §3).
// Reuses exactly the account page's reads (auth.getUser + the profiles row); the role comes from
// the server page (isOwnerUser), never from the browser. A failed read degrades to the email as the
// name plus a muted notice — it never blocks the hub.
import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { getBrowserSupabase } from '../../lib/supabase/client';

const LANGUAGE = { 'zh-CN': '中文', en: 'English' };

export default function AccountSummary({ role }) {
  const t = useTranslations('settings');
  const uiLocale = useLocale();
  const [account, setAccount] = useState({ email: '', displayName: '', plan: null, locale: null, failed: false });

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const supabase = getBrowserSupabase();
        const { data: userData, error: userError } = await supabase.auth.getUser();
        if (userError) throw userError;
        const user = userData?.user;
        if (!user) return;
        if (alive) setAccount(current => ({ ...current, email: user.email || '' }));
        const { data, error } = await supabase
          .from('profiles')
          .select('display_name, locale, timezone, plan')
          .eq('id', user.id)
          .maybeSingle();
        if (error || !data) throw error || new Error('profile not found');
        if (alive) setAccount(current => ({ ...current, displayName: data.display_name || '', plan: data.plan, locale: data.locale }));
      } catch {
        if (alive) setAccount(current => ({ ...current, failed: true }));
      }
    })();
    return () => { alive = false; };
  }, []);

  const name = account.displayName || account.email || '…';
  const letter = (name.trim()[0] || '?').toUpperCase();
  const plan = account.plan ? t(account.plan === 'pro' ? 'planPro' : 'planFree') : null;
  const language = LANGUAGE[account.locale || uiLocale] || LANGUAGE['zh-CN'];
  const line = [role, plan, language].filter(Boolean).join(' · ');

  return (
    <section
      aria-label={name}
      style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '16px 18px', marginBottom: 22, background: 'var(--glass)', border: '1px solid var(--border-glow)', borderRadius: 'var(--radius-lg)' }}
    >
      <span
        data-avatar
        aria-hidden="true"
        style={{ flex: '0 0 44px', width: 44, height: 44, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', borderRadius: 12, border: '1px solid rgba(78,205,196,0.45)', background: 'rgba(78,205,196,0.08)', color: 'var(--primary)', fontSize: 18, fontWeight: 700, fontFamily: 'var(--font-display, var(--font-body))' }}
      >
        {letter}
      </span>
      <span style={{ flex: '1 1 auto', minWidth: 0 }}>
        <span style={{ display: 'block', fontSize: 16, fontWeight: 700, color: 'var(--text)', lineHeight: 1.3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</span>
        <span data-account-line style={{ display: 'block', fontSize: 12, color: 'var(--text-muted)', marginTop: 3 }}>{line}</span>
        {account.displayName && account.email && (
          <span style={{ display: 'block', fontSize: 12, color: 'var(--text-dim)', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{account.email}</span>
        )}
        {account.failed && <span style={{ display: 'block', fontSize: 12, color: 'var(--text-dim)', marginTop: 2 }}>{t('accountLoadFailed')}</span>}
      </span>
    </section>
  );
}

'use client';
// LocalScopeBoot — mounted once from app/layout.js (design §3.7, I10).
//   1. Resolves the browser storage scope from the session as early as possible
//      and keeps it bound to sign-in / sign-out events (lib/local/session-scope.js).
//   2. Under a VERIFIED session, runs the one-time legacy migration: replay the
//      unsuffixed outbox, quarantine what still fails, then delete the unsuffixed
//      caches and database (lib/local/legacy-migration.js).
//   3. Shows a one-line notice when quarantined entries exist, offering a JSON
//      export. Quarantined entries are never deleted by the app.
//   4. Reloads the page when the account changes underneath it (sign-out or a
//      switch in another tab): every view's in-memory state belongs to the
//      previous account. Pending mutations are already durable in IndexedDB.

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import outbox from '../lib/local/outbox';
import { exportQuarantine, listQuarantine, runLegacyMigration } from '../lib/local/legacy-migration';
import { getScopeUserId, onScopeChange, scopedGetItem, scopedSetItem } from '../lib/local/scope';
import { isSigningOut } from '../lib/local/session-scope';
import { useLocalScope } from './useLocalScope';

const DISMISS_KEY = 'pa.local.quarantineNoticeDismissed';
const defaultReload = () => { try { window.location.reload(); } catch { /* unavailable */ } };

export default function LocalScopeBoot({ reload = defaultReload } = {}) {
  const t = useTranslations('localData');
  const { userId, verified, ready } = useLocalScope();
  const [quarantined, setQuarantined] = useState(0);
  const [dismissed, setDismissed] = useState(true);

  useEffect(() => {
    // Start from the account already resolved (a remount must not miss the very next change).
    let previous = getScopeUserId();
    const unsubscribe = onScopeChange(({ userId: next }) => {
      // An explicit sign-out navigates by itself once the session has ended; reloading under it
      // could interrupt the logout request and leave the cookies valid.
      if (previous && next !== previous && !isSigningOut()) reload();
      previous = next;
    });
    return unsubscribe;
  }, [reload]);

  useEffect(() => {
    if (!ready || !userId) { setQuarantined(0); return undefined; }
    let disposed = false;
    (async () => {
      if (verified) {
        try {
          const result = await runLegacyMigration({ userId, verified, replay: (opts) => outbox.replay({ fetcher: fetch, ...opts }) });
          // The replay gate held the user's own queued edits while legacy rows were pending: flush now.
          if (result?.status === 'done' && !disposed) outbox.replay({ fetcher: fetch }).catch(() => {});
        } catch (err) { console.warn('[local] legacy migration deferred:', err?.message || err); } // resumed on the next load; nothing is deleted before the journal says so
      }
      const rows = await listQuarantine(userId);
      if (disposed) return;
      setQuarantined(rows.length);
      setDismissed(scopedGetItem(DISMISS_KEY) === String(rows.length));
    })();
    return () => { disposed = true; };
  }, [ready, userId, verified]);

  const download = useCallback(async () => {
    const json = await exportQuarantine(userId);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `osborn-pa-quarantine-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [userId]);

  const dismiss = useCallback(() => {
    scopedSetItem(DISMISS_KEY, String(quarantined));
    setDismissed(true);
  }, [quarantined]);

  if (!quarantined || dismissed) return null;
  return (
    <div
      role="status"
      data-testid="legacy-quarantine-notice"
      style={{
        position: 'fixed', left: 12, right: 12, bottom: 72, zIndex: 900,
        display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
        padding: '8px 12px', fontSize: 13, lineHeight: 1.4,
        background: 'var(--glass, rgba(20,30,45,0.95))', color: 'var(--text, #e8e6e1)',
        border: '1px solid var(--border-glow, #334455)', borderRadius: 'var(--radius-lg, 12px)',
      }}
    >
      <span style={{ flex: '1 1 auto' }}>{t('quarantineNotice', { count: quarantined })}</span>
      <button type="button" onClick={download} style={{ font: 'inherit', cursor: 'pointer', padding: '4px 10px', borderRadius: 8, border: '1px solid var(--primary, #5dafb8)', background: 'transparent', color: 'var(--primary, #5dafb8)' }}>
        {t('exportQuarantine')}
      </button>
      <button type="button" onClick={dismiss} style={{ font: 'inherit', cursor: 'pointer', padding: '4px 10px', borderRadius: 8, border: '1px solid var(--border-glow, #334455)', background: 'transparent', color: 'inherit' }}>
        {t('dismiss')}
      </button>
    </div>
  );
}

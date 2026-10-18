'use client';
// components/settings/SignOutButton.jsx — sign out from the /settings hub (design 2026-10-18 §3).
// Moved from the account page unchanged in behaviour: clears this user's browser caches and
// in-memory scope first; pending offline mutations stay in their own namespace until the same user
// signs in again (design §3.7). Then a hard navigation to /login.
import { useTranslations } from 'next-intl';
import { getBrowserSupabase } from '../../lib/supabase/client';
import { signOutAndClear } from '../../lib/local/session-scope';

export default function SignOutButton() {
  const t = useTranslations('settings');
  const signOut = async () => {
    try {
      await signOutAndClear({ auth: getBrowserSupabase().auth });
    } catch {
      /* ignore */
    }
    window.location.href = '/login';
  };
  return (
    <button
      type="button"
      onClick={signOut}
      style={{
        width: '100%',
        minHeight: 48,
        padding: '12px',
        marginTop: 6,
        background: 'rgba(248,113,113,0.06)',
        border: '1px solid rgba(248,113,113,0.35)',
        borderRadius: 'var(--radius-lg)',
        color: 'var(--red)',
        fontSize: 14,
        fontWeight: 600,
        cursor: 'pointer',
        fontFamily: 'var(--font-body)',
      }}
    >
      {t('signOut')}
    </button>
  );
}

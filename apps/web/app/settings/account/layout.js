import { headers } from 'next/headers';
import { getTranslations } from 'next-intl/server';
import { resolveAuthorizedUser } from '../../api/lib/auth/resolve-user.js';
import { knowledgeSourceSettingsEnabled } from '../../api/lib/knowledge/source-policy-rollout.js';
import { settingsDirectory } from '../../api/lib/settings/directory.js';
export const dynamic = 'force-dynamic';
// Styles are local on purpose: app/auth-ui.js is a client module, so its exports are client
// references here, not readable objects (Codex r1 P1).
const LINK = { color: 'var(--accent, #64d2ff)', textDecoration: 'none', fontSize: 14 };
// Server-rendered directory under the account page: the only place the app links to the other
// settings pages, gated exactly like those pages (owner-only LLM page, flag-gated sources).
export default async function AccountSettingsLayout({ children }) {
  let links = [];
  try {
    const identity = await resolveAuthorizedUser(new Request('https://pa.invalid/', { headers: await headers() }), { integrationToken: null });
    if (identity.source === 'session' && identity.userId) links = settingsDirectory({ userId: identity.userId, sourceSettingsEnabled: id => knowledgeSourceSettingsEnabled() && knowledgeSourceSettingsEnabled(id) });
  } catch { links = []; }
  const t = await getTranslations('settings');
  const label = { clipper: t('clipperSettings'), sources: t('sourceSettings'), llm: t('llmSettings') };
  return (<>
    {children}
    {links.length > 0 && <nav aria-label={t('moreSettings')} data-settings-directory style={{ maxWidth: 480, margin: '0 auto', padding: '0 16px 32px' }}>
      <h2 style={{ fontSize: 14, color: 'var(--text-dim)', margin: '8px 0' }}>{t('moreSettings')}</h2>
      <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
        {links.map(l => <li key={l.key}><a href={l.href} style={LINK}>{label[l.key]} →</a></li>)}
      </ul>
    </nav>}
  </>);
}

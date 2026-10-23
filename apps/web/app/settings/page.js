// app/settings/page.js — the settings hub (design 2026-10-18 §2/§3). Server Component: identity is
// resolved here, the directory decides which rows exist (same gates as the target pages, so no link
// ever 404s), and the three groups render as one component tree that globals.css lays out as a
// phone list or a desktop nav + cards. Client islands (identity card, sign-out, anchor nav) are
// imported as default components only — never a named value from a client module (#131 P1).
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { resolveAuthorizedUser } from '../api/lib/auth/resolve-user.js';
import { isOwnerUser } from '../api/lib/auth/owner-integration.js';
import { knowledgeSourceSettingsEnabled } from '../api/lib/knowledge/source-policy-rollout.js';
import { settingsDirectory } from '../api/lib/settings/directory.js';
import { SettingsShell, SettingsGroup, SettingsRow } from '../../components/settings/shell/index.jsx';
import AccountSummary from '../../components/settings/AccountSummary.jsx';
import SignOutButton from '../../components/settings/SignOutButton.jsx';
import SettingsHubNav from '../../components/settings/SettingsHubNav.jsx';

export const dynamic = 'force-dynamic';

const GROUP_LABEL = { account: 'groupAccount', connect: 'groupConnect', knowledge: 'groupKnowledge' };
const ROW_LABEL = { profile: 'rowProfile', security: 'rowSecurity', users: 'rowUsers', channels: 'rowChannels', clipper: 'rowClipper', agents: 'rowAgents', llm: 'rowLlm', sources: 'rowSources' };

export default async function SettingsHubPage() {
  const identity = await resolveAuthorizedUser(new Request('https://pa.invalid/', { headers: await headers() }), { integrationToken: null });
  if (identity.source !== 'session' || !identity.userId) redirect('/login');
  const t = await getTranslations('settings');
  const groups = settingsDirectory({
    userId: identity.userId,
    sourceSettingsEnabled: id => knowledgeSourceSettingsEnabled() && knowledgeSourceSettingsEnabled(id),
  });
  const role = t(isOwnerUser(identity.userId) ? 'roleOwner' : 'roleUser');
  const navItems = groups.map(group => ({ id: `group-${group.key}`, label: t(GROUP_LABEL[group.key]) }));

  return (
    <SettingsShell maxWidth={1040}>
      <header style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: 18 }}>
        <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700, color: 'var(--text)' }}>{t('hubTitle')}</h1>
      </header>
      <div className="pa-settings-hub">
        <SettingsHubNav items={navItems} label={t('hubTitle')} />
        <div style={{ minWidth: 0 }}>
          <AccountSummary role={role} />
          {groups.map(group => {
            const accent = group.key === 'knowledge';
            return (
              <SettingsGroup key={group.key} id={`group-${group.key}`} title={t(GROUP_LABEL[group.key])} accent={accent}>
                {group.rows.map(row => (
                  <SettingsRow
                    key={row.key}
                    href={row.href}
                    icon={row.key}
                    title={t(ROW_LABEL[row.key])}
                    hint={t(`${ROW_LABEL[row.key]}Hint`)}
                    badge={row.ownerOnly ? t('ownerOnly') : undefined}
                    accent={accent}
                  />
                ))}
              </SettingsGroup>
            );
          })}
          <SignOutButton />
          <p style={{ margin: '28px 0 0', textAlign: 'center', fontSize: 11, color: 'var(--text-dim)', letterSpacing: '0.08em' }}>{t('brand')}</p>
        </div>
      </div>
    </SettingsShell>
  );
}

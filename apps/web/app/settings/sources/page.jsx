import { notFound, redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import SourceSettings from '../../../components/knowledge/SourceSettings.jsx';
import { SettingsShell, SettingsPageHeader } from '../../../components/settings/shell/index.jsx';
import { knowledgeSourceSettingsEnabled } from '../../api/lib/knowledge/source-policy-rollout.js';
import { resolveSourceSession } from '../../api/lib/knowledge/source-policy-api.js';

export default async function SourceSettingsPage() {
  if (!knowledgeSourceSettingsEnabled()) notFound();
  const identity = await resolveSourceSession();
  if (identity.source !== 'session' || !identity.userId) redirect('/login');
  if (!knowledgeSourceSettingsEnabled(identity.userId)) notFound();
  const t = await getTranslations('settings');
  // Unified settings shell and header (hub design 2026-10-18 §2); SourceSettings keeps its own layout below.
  return (
    <SettingsShell maxWidth={1080}>
      <SettingsPageHeader title={t('rowSources')} group={t('groupKnowledge')} hubLabel={t('hubTitle')} backLabel={t('backToSettings')} />
      <SourceSettings principal={identity.userId.toLowerCase()} />
    </SettingsShell>
  );
}

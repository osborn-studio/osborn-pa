import { notFound, redirect } from 'next/navigation';
import SourceSettings from '../../../components/knowledge/SourceSettings.jsx';
import { knowledgeSourceSettingsEnabled } from '../../api/lib/knowledge/source-policy-rollout.js';
import { resolveSourceSession } from '../../api/lib/knowledge/source-policy-api.js';

export default async function SourceSettingsPage() {
  if (!knowledgeSourceSettingsEnabled()) notFound();
  const identity = await resolveSourceSession();
  if (identity.source !== 'session' || !identity.userId) redirect('/login');
  if (!knowledgeSourceSettingsEnabled(identity.userId)) notFound();
  return <SourceSettings principal={identity.userId.toLowerCase()} />;
}

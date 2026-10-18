import { notFound, redirect } from 'next/navigation';
import LlmSettings from '../../../components/settings/LlmSettings.jsx';
import { resolveAuthorizedUser } from '../../api/lib/auth/resolve-user.js';
import { isOwnerUser } from '../../api/lib/auth/owner-integration.js';
import { headers } from 'next/headers';
export const dynamic = 'force-dynamic';
export default async function LlmSettingsPage() {
  const identity = await resolveAuthorizedUser(new Request('https://pa.invalid/', { headers: await headers() }), { integrationToken: null });
  if (identity.source !== 'session' || !identity.userId) redirect('/login');
  // Same owner rule as the directory, the API and the AppShell capability (hub design 2026-10-18 §5).
  if (!isOwnerUser(identity.userId, process.env)) notFound();
  return <LlmSettings />;
}

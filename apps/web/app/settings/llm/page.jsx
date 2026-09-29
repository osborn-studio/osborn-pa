import { notFound, redirect } from 'next/navigation';
import LlmSettings from '../../../components/settings/LlmSettings.jsx';
import { resolveAuthorizedUser } from '../../api/lib/auth/resolve-user.js';
import { headers } from 'next/headers';
export const dynamic = 'force-dynamic';
export default async function LlmSettingsPage() {
  const identity = await resolveAuthorizedUser(new Request('https://pa.invalid/', { headers: await headers() }), { integrationToken: null });
  if (identity.source !== 'session' || !identity.userId) redirect('/login');
  if (identity.userId !== process.env.OWNER_USER_ID) notFound();
  return <LlmSettings />;
}

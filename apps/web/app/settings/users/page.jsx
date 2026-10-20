// /settings/users — invitations (second-user design §4.1). Owner only, the same rule as /settings/llm and
// the settings directory; the API (/api/admin/invite) separately requires profiles.role = 'admin'.
import { notFound, redirect } from 'next/navigation';
import { headers } from 'next/headers';
import UserInvites from '../../../components/settings/UserInvites.jsx';
import { resolveAuthorizedUser } from '../../api/lib/auth/resolve-user.js';
import { isOwnerUser } from '../../api/lib/auth/owner-integration.js';

export const dynamic = 'force-dynamic';

export default async function UsersSettingsPage() {
  const identity = await resolveAuthorizedUser(new Request('https://pa.invalid/', { headers: await headers() }), { integrationToken: null });
  if (identity.source !== 'session' || !identity.userId) redirect('/login');
  if (!isOwnerUser(identity.userId, process.env)) notFound();
  return <UserInvites />;
}

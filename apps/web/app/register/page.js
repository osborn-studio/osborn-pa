// app/register/page.js — public sign-up is closed (second-user design §4.1): accounts are created by an
// admin invitation. Unless SIGNUPS_ENABLED is exactly 'true' this renders the invitation notice and the
// sign-up form (the only Supabase sign-up call in the app) is never sent to the browser. The middleware lets
// /register itself through in that case (so this notice is reachable) and redirects any /register/* path;
// Supabase's disable_signup is the other fence.
import InviteOnly from './InviteOnly.jsx';
import RegisterForm from './RegisterForm.jsx';

export const dynamic = 'force-dynamic';

export default async function RegisterPage() {
  if (process.env.SIGNUPS_ENABLED !== 'true') return <InviteOnly />;
  return <RegisterForm oauthEnabled={process.env.OAUTH_PROVIDERS_ENABLED === 'true'} />;
}

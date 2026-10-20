// app/login/page.js — server wrapper for the login form. OAuth buttons stay hidden unless the
// deployment sets OAUTH_PROVIDERS_ENABLED=true (second-user design §4.1); which providers then show
// is still NEXT_PUBLIC_AUTH_OAUTH_PROVIDERS. Read per request so a flag change needs no rebuild.
import LoginForm from './LoginForm.jsx';

export const dynamic = 'force-dynamic';

export default async function LoginPage() {
  return <LoginForm oauthEnabled={process.env.OAUTH_PROVIDERS_ENABLED === 'true'} />;
}

// app/api/lib/auth/integration-auth.js
// Shared bearer gate for trusted-integration routes.
//
// Accepts either the private INTEGRATION_TOKEN (server-side integrations
// only; never shipped to the browser) or the shared INBOX_TOKEN (public via
// NEXT_PUBLIC_INBOX_TOKEN for browser capture surfaces). Keeping both valid
// lets the two credentials rotate independently.

export function integrationBearerAuth(request) {
  const header = request?.headers?.get?.("authorization") || "";
  const m = header.match(/^Bearer\s+(.+)$/i);
  const tok = m ? m[1].trim() : null;
  if (!tok) return false;
  const integrationToken = process.env.INTEGRATION_TOKEN;
  const inboxToken = process.env.INBOX_TOKEN;
  if (integrationToken && tok === integrationToken) return true;
  if (inboxToken && tok === inboxToken) return true;
  return false;
}

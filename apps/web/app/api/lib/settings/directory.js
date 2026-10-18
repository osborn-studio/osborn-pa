// Which settings pages a signed-in user may enter from /settings/account (the only hub the app
// links to). Decided server-side with the same gates the target pages apply, so a link never leads
// to a 404: clipper tokens for every account, knowledge source settings behind its rollout flag,
// the LLM configuration page for the owner only.
import { isOwnerUser } from '../auth/owner-integration.js';
export function settingsDirectory({ userId, env = process.env, sourceSettingsEnabled }) {
  if (typeof userId !== 'string' || !userId) return [];
  const links = [{ key: 'clipper', href: '/settings/clipper' }];
  if (sourceSettingsEnabled?.(userId)) links.push({ key: 'sources', href: '/settings/sources' });
  if (isOwnerUser(userId, env)) links.push({ key: 'llm', href: '/settings/llm' });
  return links;
}

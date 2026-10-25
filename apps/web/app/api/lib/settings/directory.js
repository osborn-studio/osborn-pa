// Which settings pages a signed-in user may enter from /settings (the hub, the only place the app
// links to the other settings pages). Decided server-side with the same gates the target pages
// apply, so a link never leads to a 404: account and connection rows for every signed-in user (plus
// the owner-only invitations row under account),
// knowledge source settings behind its rollout flag, the LLM configuration page for the owner only
// (design 2026-10-18 §3/§5). The knowledge group is dropped when nothing in it is allowed; "owner
// only" is a property of the LLM row, not of the group (an allowlisted second user may see sources).
import { isOwnerUser } from '../auth/owner-integration.js';

const row = (key, href, extra = {}) => ({ key, href, ...extra });

export function settingsDirectory({ userId, env = process.env, sourceSettingsEnabled }) {
  if (typeof userId !== 'string' || !userId) return [];
  const groups = [
    { key: 'account', rows: [
      row('profile', '/settings/account#profile'), row('security', '/settings/account#security'),
      // Invitations (second-user design §4.1): the owner/admin only, same rule as the page.
      isOwnerUser(userId, env) && row('users', '/settings/users', { ownerOnly: true }),
    ].filter(Boolean) },
    // Agent access (agent gateway spec §5): personal agent tokens, every signed-in user, like the clipper row.
    { key: 'connect', rows: [row('channels', '/settings/channels'), row('clipper', '/settings/clipper'), row('agents', '/settings/agents')] },
    { key: 'knowledge', rows: [
      isOwnerUser(userId, env) && row('llm', '/settings/llm', { ownerOnly: true }),
      sourceSettingsEnabled?.(userId) && row('sources', '/settings/sources'),
    ].filter(Boolean) },
  ];
  return groups.filter(group => group.rows.length > 0);
}

/** The flat list of allowed links, derived from the groups (what the pre-hub directory returned). */
export function settingsLinks(args) {
  return settingsDirectory(args).flatMap(group => group.rows);
}

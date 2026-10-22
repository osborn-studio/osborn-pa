// app/api/lib/channel-binding.js — verified channel bindings (second-user design §3.4, I6).
// Server-only helpers over the P0-e RPCs (migration 20261011120000_channel_binding):
//   * channelBindingFor      — the user's binding row or null (throws when the lookup fails).
//   * telegramDestination    — where a scheduled delivery for `userId` may go. A verified binding
//                              wins; the TELEGRAM_CHAT_ID env fallback applies to the OWNER ONLY
//                              and only while the owner has no binding row at all (transition: the
//                              deploy must not break the owner before the operator binds them).
//                              An unbound-by-choice owner keeps a revoked row, so the fallback is
//                              gone for good once any binding existed. Never returns the env chat
//                              for a non-owner.
//   * ownerTelegramSenderAuthorized — webhook sender gate: the sender must be the owner's verified
//                              Telegram id; same owner-only transition fallback to the env allowlist.
//   * completeTelegramLink   — consumes a /link code (service RPC).
//   * grantedUsers           — feature_grant_users(p_feature) as a list of ids (service RPC).
// No ids or chat ids are logged here; callers log counts only.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EXTERNAL_ID = /^[A-Za-z0-9_:.-]{1,64}$/;
const NONCE = /^[A-Za-z0-9_-]{16,128}$/;
export const TELEGRAM = 'telegram';

const canonical = (value) => (typeof value === 'string' && UUID.test(value.trim()) ? value.trim().toLowerCase() : null);

async function serviceDb(deps) {
  if (deps.getDb) return deps.getDb();
  return (await import('./knowledge/supabase.js')).getServiceSupabase();
}

export function isOwner(userId, env = process.env) {
  const id = canonical(userId);
  return Boolean(id) && id === canonical(env?.OWNER_USER_ID);
}

/** Comma-separated env allowlist of Telegram chat/user ids (legacy owner configuration). */
export function envTelegramAllowlist(env = process.env) {
  const raw = env?.TELEGRAM_ALLOWED_CHAT_IDS || env?.TELEGRAM_CHAT_ID || '';
  return String(raw).split(',').map((value) => value.trim()).filter(Boolean);
}

/**
 * @returns {Promise<{external_id: string, verified_at: string|null, revoked_at: string|null}|null>}
 *   null only when the user never bound the channel. A row with verified_at null is either
 *   un-verified (external_id changed) or explicitly revoked (channel_unbind): both fail closed and
 *   neither re-enables the owner-only env fallback.
 * @throws when the lookup itself fails (callers must fail closed)
 */
export async function channelBindingFor(userId, channel = TELEGRAM, deps = {}) {
  const id = canonical(userId);
  if (!id) return null;
  const db = await serviceDb(deps);
  const { data, error } = await db.rpc('channel_binding_for', { p_user: id, p_channel: channel });
  if (error) throw new Error('channel_binding_unavailable');
  if (data === null || data === undefined) return null;
  if (typeof data !== 'object' || typeof data.external_id !== 'string' || !EXTERNAL_ID.test(data.external_id)) {
    throw new Error('channel_binding_unavailable');
  }
  return { external_id: data.external_id, verified_at: data.verified_at ?? null, revoked_at: data.revoked_at ?? null };
}

/**
 * Destination chat for a scheduled Telegram delivery to `userId`.
 * @returns {Promise<{chatId: string, source: 'binding'|'env_fallback'}|null>} null → skip delivery
 * @throws when the binding lookup fails
 */
export async function telegramDestination(userId, env = process.env, deps = {}) {
  const binding = await channelBindingFor(userId, TELEGRAM, deps);
  if (binding) return binding.verified_at ? { chatId: binding.external_id, source: 'binding' } : null;
  if (isOwner(userId, env)) {
    const chatId = String(env?.TELEGRAM_CHAT_ID || '').trim();
    if (chatId) return { chatId, source: 'env_fallback' };
  }
  return null;
}

/**
 * Is this Telegram sender the owner, for an owner operation in a private chat?
 * @param {{senderId: unknown, chatId: unknown}} input
 * @returns {Promise<boolean>} fail-closed; throws only when the binding lookup fails
 */
export async function ownerTelegramSenderAuthorized({ senderId, chatId }, env = process.env, deps = {}) {
  const sender = senderId === undefined || senderId === null ? '' : String(senderId);
  const chat = chatId === undefined || chatId === null ? '' : String(chatId);
  if (!/^-?\d{1,20}$/.test(sender) || !/^-?\d{1,20}$/.test(chat)) return false;
  const owner = canonical(env?.OWNER_USER_ID);
  if (!owner) return false;
  const binding = await channelBindingFor(owner, TELEGRAM, deps);
  if (binding) return Boolean(binding.verified_at) && binding.external_id === sender;
  // Transition fallback (owner not yet bound): the legacy env allowlist, which must name the sender
  // and the chat. In a private chat both are the owner's Telegram id.
  const allowed = envTelegramAllowlist(env);
  return allowed.length > 0 && allowed.includes(sender) && allowed.includes(chat);
}

/**
 * Is this Telegram sender `userId`, for an operation on that user's own data in a private chat?
 * The owner keeps the owner transition fallback (ownerTelegramSenderAuthorized); every other user is
 * authorized only by their own verified binding (never an env allowlist). Fail-closed; throws only when the
 * binding lookup fails.
 * @param {string} userId
 * @param {{senderId: unknown, chatId: unknown}} input
 * @returns {Promise<boolean>}
 */
export async function userTelegramSenderAuthorized(userId, { senderId, chatId }, env = process.env, deps = {}) {
  const user = canonical(userId);
  if (!user) return false;
  if (isOwner(user, env)) return ownerTelegramSenderAuthorized({ senderId, chatId }, env, deps);
  const sender = senderId === undefined || senderId === null ? '' : String(senderId);
  const chat = chatId === undefined || chatId === null ? '' : String(chatId);
  if (!/^-?\d{1,20}$/.test(sender) || !/^-?\d{1,20}$/.test(chat) || sender !== chat) return false;
  const binding = await channelBindingFor(user, TELEGRAM, deps);
  return Boolean(binding?.verified_at) && binding.external_id === sender;
}

/**
 * Consume a /link code for a Telegram sender.
 * @returns {Promise<{ok: true, user_id: string, external_id: string}|{ok: false, code: string}>}
 */
export async function completeTelegramLink(nonce, externalId, deps = {}) {
  const code = typeof nonce === 'string' ? nonce.trim() : '';
  const ext = externalId === undefined || externalId === null ? '' : String(externalId);
  if (!NONCE.test(code) || !EXTERNAL_ID.test(ext)) return { ok: false, code: 'CHANNEL_LINK_INVALID' };
  const db = await serviceDb(deps);
  const { data, error } = await db.rpc('channel_link_complete', { p_channel: TELEGRAM, p_nonce: code, p_external_id: ext });
  if (error || !data || typeof data !== 'object') return { ok: false, code: 'CHANNEL_LINK_UNAVAILABLE' };
  if (data.ok !== true) return { ok: false, code: typeof data.code === 'string' ? data.code : 'CHANNEL_LINK_INVALID' };
  return { ok: true, user_id: data.user_id, external_id: data.external_id };
}

/**
 * Users holding `feature` (public.feature_grant), in grant order.
 * @returns {Promise<string[]>}
 * @throws when the lookup fails
 */
export async function grantedUsers(feature, deps = {}) {
  if (typeof feature !== 'string' || !/^[a-z][a-z0-9_]{1,39}$/.test(feature)) return [];
  const db = await serviceDb(deps);
  const { data, error } = await db.rpc('feature_grant_users', { p_feature: feature });
  if (error || !Array.isArray(data)) throw new Error('feature_grant_users_unavailable');
  const seen = new Set();
  for (const row of data) {
    const id = canonical(row && typeof row === 'object' ? row.user_id : row);
    if (id) seen.add(id);
  }
  return [...seen];
}

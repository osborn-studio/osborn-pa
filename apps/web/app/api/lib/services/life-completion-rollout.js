// Server-only rollout; never read a NEXT_PUBLIC flag or infer a caller from owner.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const completionUserId = value => typeof value === 'string' && UUID.test(value) ? value.toLowerCase() : null;

export function lifeCompletionCommandsEnabled(userId) {
  const id = completionUserId(userId);
  if (!id) return false;
  const mode = process.env.LIFE_COMPLETION_COMMANDS;
  if (mode === 'on') return ['development', 'test'].includes(process.env.NODE_ENV);
  if (mode === 'owner') return id === completionUserId(process.env.OWNER_USER_ID?.trim());
  if (mode === 'allowlist') {
    return (process.env.LIFE_COMPLETION_COMMANDS_ALLOWLIST || '').split(',')
      .some(value => completionUserId(value.trim()) === id);
  }
  return false;
}

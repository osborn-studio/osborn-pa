export const EMAIL_REQUEST_COOLDOWN_MS = 60_000;

export function emailCooldownStorageKey(action) {
  return `osborn-pa:auth-email:${action}:cooldown-until`;
}

export function remainingEmailCooldownSeconds(cooldownUntil, now = Date.now()) {
  if (!Number.isFinite(cooldownUntil)) return 0;
  return Math.max(0, Math.ceil((cooldownUntil - now) / 1_000));
}

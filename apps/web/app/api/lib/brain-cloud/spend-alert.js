// Decision for the "unknown spend reservation" Telegram alert (docs/superpowers/specs/2026-10-23-brain-spend-unknown-alert-design.md).
// Input is the counts-only result of public.brain_spend_reconcile(p_user). `unknown` reservations belong to
// jobs that executed but have no usage evidence; they are kept forever by design, so a long-lived one means
// the Brain host is not reporting usage. Counts and hours only — never an id.
export const SPEND_UNKNOWN_ALERT_HOURS = 48;

// `now` is part of the signature like assessStall/assessDailyStall (room for a cooldown); unused today.
export function assessSpend(result, _now) {
  const unknown = result?.unknown;
  const hours = result?.unknown_oldest_hours;
  if (result?.ok !== true || !Number.isSafeInteger(unknown) || unknown < 0 || typeof hours !== 'number' || !Number.isFinite(hours) || hours < 0) {
    return { alert: false, unknown: 0, oldestHours: null };
  }
  const oldestHours = Math.floor(hours);
  return { alert: unknown > 0 && oldestHours >= SPEND_UNKNOWN_ALERT_HOURS, unknown, oldestHours };
}

export function spendMessage(a) {
  return `有 ${a.unknown} 笔 Brain 分析费用预留超过 ${a.oldestHours} 小时未结清，请检查 Brain 主机是否在线`;
}

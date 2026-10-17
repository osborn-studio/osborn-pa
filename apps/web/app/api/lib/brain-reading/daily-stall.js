// Daily reading-loop stall detection for the PA-side Telegram alert. The loop is a Vercel cron
// (/api/brain-reading-daily, 00:10 UTC) that fails closed on any dependency (the deletion ledger
// above all), so a dependency outage shows up only as missing daily_run rows. One missed run is
// caught by the 07:20 UTC health slot: 00:38 → 07:20 next day is 30.7 h.
export const DAILY_STALL_MS = 30 * 3600e3;
const hours = ms => Math.floor(ms / 3600e3);

export function assessDailyStall(health, now) {
  // The scheduler itself skips a paused policy or a clearing account: silence there is intended.
  const paused = health?.policy_enabled === false || health?.clearing === true;
  const last = Date.parse(health?.last_run_at ?? '');
  if (!Number.isFinite(last)) return { stalled: false, paused, neverRan: true };
  const sinceMs = now - last;
  return {
    stalled: !paused && sinceMs >= DAILY_STALL_MS,
    paused,
    neverRan: false,
    hoursSince: hours(sinceMs),
    lastRunAt: health.last_run_at,
    lastStatus: typeof health.last_status === 'string' ? health.last_status : null,
  };
}

// Times and a status word only; never user ids, plan contents or article data.
export function dailyStallMessage(a) {
  const when = String(a.lastRunAt).replace('T', ' ').slice(0, 16);
  return [
    '⚠️ <b>每日阅读循环已停</b>',
    `已 ${a.hoursSince} 小时没有新的每日运行；最后一次 ${when} UTC${a.lastStatus ? `（状态 ${a.lastStatus}）` : ''}。`,
    '先查删除账本：curl -sI https://ledger.osbornpa.com/ 应返回 404（不是连接失败）；',
    '再看 Vercel cron /api/brain-reading-daily 的最近日志。',
  ].join('\n');
}

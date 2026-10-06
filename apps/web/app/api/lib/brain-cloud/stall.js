// Cloud Brain stall detection for the PA-side Telegram alert. The cloud runtime has no outbound
// channel of its own, so PA watches the queue: authorized work waiting 6h+ while the runtime shows
// no claim, start or publication for 6h+ means it is paused or down.
export const STALL_MS = 6 * 3600e3;
const hours = ms => Math.floor(ms / 3600e3);

export function assessStall(health, now) {
  const waiting = Number.isSafeInteger(health?.waiting) ? health.waiting : 0;
  const oldest = Date.parse(health?.oldest_waiting_at ?? '');
  if (!waiting || !Number.isFinite(oldest)) return { stalled: false, waiting };
  const last = Date.parse(health?.last_activity_at ?? '');
  const idleMs = Number.isFinite(last) ? now - last : null;
  const stalled = now - oldest >= STALL_MS && (idleMs === null || idleMs >= STALL_MS);
  return {
    stalled,
    waiting,
    waitingHours: hours(now - oldest),
    idleHours: idleMs === null ? null : hours(idleMs),
    firstExpiryAt: health?.first_expiry_at ?? null,
  };
}

// Counts and times only; never article titles or content.
export function stallMessage(a) {
  return [
    '⚠️ <b>云端 Brain 可能已暂停</b>',
    `${a.waiting} 篇文章等待分析，最早一篇已等 ${a.waitingHours} 小时；`,
    a.idleHours === null ? '云端从未开始处理。' : `云端已 ${a.idleHours} 小时没有处理进展。`,
    a.firstExpiryAt ? `最早一篇将于 ${a.firstExpiryAt.replace('T', ' ').slice(0, 16)} UTC 过期。` : '',
    '检查：主机上 console.py status（paused / machine.runner）。',
  ].filter(Boolean).join('\n');
}

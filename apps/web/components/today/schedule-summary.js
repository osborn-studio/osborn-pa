function isValidCount(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= 10000;
}

export function deriveScheduleSummaryState(decision) {
  const summary = decision?.scheduleSummary;
  if (summary === null || typeof summary !== 'object') return { state: 'none' };
  const prototype = Object.getPrototypeOf(summary);
  if (prototype !== Object.prototype && prototype !== null) return { state: 'none' };

  const { status, eventCount, blocks, focusMinutesKind, focusMinutes, conflicts } = summary;
  if (status === undefined) {
    // The v1 privacy projection also returns an empty list when no source was supplied.
    const count = eventCount ?? (Array.isArray(blocks) ? blocks.length : 0);
    return isValidCount(count) && count > 0 ? { state: 'observed', count } : { state: 'unavailable' };
  }

  if (status !== 'ready' && status !== 'partial') return { state: 'unavailable' };
  if (eventCount == null && status === 'ready') return { state: 'unavailable' };
  if (eventCount != null && !isValidCount(eventCount)) return { state: 'unavailable' };

  const derived = eventCount > 0
    ? { state: status === 'ready' ? 'events' : 'partial', count: eventCount }
    : { state: status === 'ready' ? 'empty' : 'partial_empty' };

  if (focusMinutesKind === 'observed' && Number.isFinite(focusMinutes)) {
    const minutes = Math.round(focusMinutes);
    if (minutes >= 1 && minutes <= 1440) derived.focusMinutes = minutes;
  }
  if (isValidCount(conflicts) && conflicts > 0) derived.conflicts = conflicts;
  return derived;
}

const messageKeys = {
  none: 'scheduleNone',
  unavailable: 'scheduleUnavailable',
  empty: 'scheduleEmpty',
  events: 'scheduleEvents',
  partial: 'schedulePartial',
  partial_empty: 'schedulePartialEmpty',
  observed: 'scheduleObserved',
};

export function formatScheduleSummary({ state, count, focusMinutes, conflicts }, t) {
  const key = messageKeys[state];
  const line = count == null ? t(key) : t(key, { count });
  if (state === 'none' || state === 'unavailable' || state === 'observed') return line;

  const parts = [line];
  if (focusMinutes != null) parts.push(t('scheduleFocusRecorded', { minutes: focusMinutes }));
  if (conflicts != null) parts.push(t('scheduleConflicts', { count: conflicts }));
  return parts.join(' · ');
}

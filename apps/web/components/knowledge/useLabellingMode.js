'use client';
// Blind labelling mode (knowledge loop item 9): while on, Brain verdicts stay hidden in the list and
// plan, and on an article until its before-reading label is given. Per-viewer convenience only.
import { useCallback, useEffect, useState } from 'react';

export const LABELLING_KEY = 'pa.reader.labelling';
export const SEEN_KEY = 'pa.reader.verdictSeen';
const EVENT = 'pa-labelling-mode';
const SEEN_LIMIT = 2000;
const read = () => { try { return window.localStorage.getItem(LABELLING_KEY) === 'on'; } catch { return false; } };
export const readLabellingMode = read;
const seen = () => { try { const v = JSON.parse(window.localStorage.getItem(SEEN_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
/** Articles whose Brain verdict has been shown on this device; a later label is not blind. */
export function wasVerdictSeen(savedId) { return !!savedId && seen().includes(savedId); }
export function markVerdictSeen(savedId) {
  if (!savedId) return;
  const ids = seen();
  if (ids.includes(savedId)) return;
  try { window.localStorage.setItem(SEEN_KEY, JSON.stringify([...ids, savedId].slice(-SEEN_LIMIT))); } catch { /* convenience only */ }
}

// Returns [on, set, ready]. Until the stored preference is read (`ready`), callers must treat the
// mode as possibly on: show no verdict and record no exposure.
export function useLabellingMode() {
  const [on, setOn] = useState(null);
  useEffect(() => {
    // `?labelling=on` (the calibration page's "开始盲标" link) switches the mode on before the
    // first render resolves, so no verdict badge is ever shown on the way into the Reader.
    // The flag is consumed once (removed from the URL), so switching the mode off later sticks.
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.get('labelling') === 'on') {
        window.localStorage.setItem(LABELLING_KEY, 'on');
        url.searchParams.delete('labelling');
        window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
        window.dispatchEvent(new Event(EVENT));
      }
    } catch { /* convenience only */ }
    const sync = () => setOn(read());
    sync();
    window.addEventListener(EVENT, sync);
    window.addEventListener('storage', sync);
    return () => { window.removeEventListener(EVENT, sync); window.removeEventListener('storage', sync); };
  }, []);
  const set = useCallback((value) => {
    try { window.localStorage.setItem(LABELLING_KEY, value ? 'on' : 'off'); } catch { /* convenience only */ }
    setOn(!!value);
    window.dispatchEvent(new Event(EVENT));
  }, []);
  return [on === true, set, on !== null];
}

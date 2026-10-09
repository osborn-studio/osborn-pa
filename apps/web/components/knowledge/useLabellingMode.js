'use client';
// Blind labelling mode (knowledge loop item 9): while on, Brain verdicts stay hidden in the list and
// plan, and on an article until its before-reading label is given. Per-viewer convenience only.
// Stored per signed-in user (`pa.reader.labelling:<uid>`, `pa.reader.verdictSeen:<uid>`, design §3.7):
// which verdicts one account has seen must not leak into another account's blind labels.
import { useCallback, useEffect, useState } from 'react';
import { scopedGetItem, scopedSetItem } from '../../lib/local/scope.js';
import { ensureScope } from '../../lib/local/session-scope.js';

export const LABELLING_KEY = 'pa.reader.labelling';
export const SEEN_KEY = 'pa.reader.verdictSeen';
const EVENT = 'pa-labelling-mode';
const SEEN_LIMIT = 2000;
const read = () => scopedGetItem(LABELLING_KEY) === 'on';
export const readLabellingMode = read;
const seen = () => { try { const v = JSON.parse(scopedGetItem(SEEN_KEY) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
/** Articles whose Brain verdict has been shown to this account on this device; a later label is not blind. */
export function wasVerdictSeen(savedId) { return !!savedId && seen().includes(savedId); }
export function markVerdictSeen(savedId) {
  if (!savedId) return;
  const ids = seen();
  if (ids.includes(savedId)) return;
  scopedSetItem(SEEN_KEY, JSON.stringify([...ids, savedId].slice(-SEEN_LIMIT)));
}

// Returns [on, set, ready]. Until the stored preference is read (`ready`), callers must treat the
// mode as possibly on: show no verdict and record no exposure.
export function useLabellingMode() {
  const [on, setOn] = useState(null);
  useEffect(() => {
    let disposed = false;
    const sync = () => setOn(read());
    // The stored preference belongs to the session user: resolve the scope before the first read.
    ensureScope().then(() => {
      if (disposed) return;
      // `?labelling=on` (the calibration page's "开始盲标" link) switches the mode on before the
      // first render resolves, so no verdict badge is ever shown on the way into the Reader.
      // The flag is consumed once (removed from the URL), so switching the mode off later sticks.
      try {
        const url = new URL(window.location.href);
        if (url.searchParams.get('labelling') === 'on') {
          scopedSetItem(LABELLING_KEY, 'on');
          url.searchParams.delete('labelling');
          window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
          window.dispatchEvent(new Event(EVENT));
        }
      } catch { /* convenience only */ }
      sync();
    });
    window.addEventListener(EVENT, sync);
    window.addEventListener('storage', sync);
    return () => { disposed = true; window.removeEventListener(EVENT, sync); window.removeEventListener('storage', sync); };
  }, []);
  const set = useCallback((value) => {
    scopedSetItem(LABELLING_KEY, value ? 'on' : 'off');
    setOn(!!value);
    window.dispatchEvent(new Event(EVENT));
  }, []);
  return [on === true, set, on !== null];
}

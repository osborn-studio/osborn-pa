'use client';
// Blind labelling mode (knowledge loop item 9): while on, Brain verdicts stay hidden in the list and
// plan, and on an article until its before-reading label is given. Per-viewer convenience only.
// Stored per signed-in user (design §3.7): the mode is a cache-class preference
// (`pa.reader.labelling:<uid>`, cleared on sign-out); the verdict-exposure history is DURABLE
// per-user data (`pa.reader.verdictSeen:keep:<uid>`): nothing on the server can rebuild which
// verdicts this account has already seen, and a sign-out must not let a seen article be labelled
// "blind" later. Neither leaks into another account's blind labels.
import { useCallback, useEffect, useState } from 'react';
import { getScopeUserId, onScopeChange, scopedGetItem, scopedSetItem, storageKey } from '../../lib/local/scope.js';
import { ensureScope } from '../../lib/local/session-scope.js';

export const LABELLING_KEY = 'pa.reader.labelling';
export const SEEN_KEY = 'pa.reader.verdictSeen';
const EVENT = 'pa-labelling-mode';
const SEEN_LIMIT = 2000;
const read = () => scopedGetItem(LABELLING_KEY) === 'on';
export const readLabellingMode = read;
const seen = () => { try { const v = JSON.parse(scopedGetItem(SEEN_KEY, { durable: true }) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
/** Articles whose Brain verdict has been shown to this account on this device; a later label is not blind. */
export function wasVerdictSeen(savedId) { return !!savedId && seen().includes(savedId); }
export function markVerdictSeen(savedId) {
  if (!savedId) return;
  const ids = seen();
  if (ids.includes(savedId)) return;
  scopedSetItem(SEEN_KEY, JSON.stringify([...ids, savedId].slice(-SEEN_LIMIT)), { durable: true });
}

// Returns [on, set, ready]. Until the stored preference is read (`ready`), callers must treat the
// mode as possibly on: show no verdict and record no exposure.
export function useLabellingMode() {
  const [on, setOn] = useState(null);
  useEffect(() => {
    let disposed = false;
    let scoped = false; // no read (and no `ready`) until the session user is known
    // Resolved with no session user: there is no per-user preference to protect (the Reader needs a
    // session anyway); a later session re-syncs through onScopeChange.
    const sync = () => { if (disposed || !scoped) return; setOn(getScopeUserId() ? read() : false); };
    // Only this user's key (or a whole-storage clear) matters; other tabs' unrelated writes are ignored.
    const onStorage = (event) => {
      const uid = getScopeUserId();
      if (!uid) return;
      if (event.key == null || event.key === storageKey(LABELLING_KEY, uid)) sync();
    };
    const unsubscribe = onScopeChange(() => { scoped = true; sync(); });
    // The stored preference belongs to the session user: resolve the scope before the first read.
    ensureScope().then(() => {
      if (disposed) return;
      scoped = true;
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
    window.addEventListener('storage', onStorage);
    return () => { disposed = true; unsubscribe(); window.removeEventListener(EVENT, sync); window.removeEventListener('storage', onStorage); };
  }, []);
  const set = useCallback((value) => {
    scopedSetItem(LABELLING_KEY, value ? 'on' : 'off');
    setOn(!!value);
    window.dispatchEvent(new Event(EVENT));
  }, []);
  return [on === true, set, on !== null];
}

'use client';
// Blind labelling mode (knowledge loop item 9): while on, Brain verdicts stay hidden in the list and
// plan, and on an article until its before-reading label is given. Per-viewer convenience only.
import { useCallback, useEffect, useState } from 'react';

export const LABELLING_KEY = 'pa.reader.labelling';
const EVENT = 'pa-labelling-mode';
const read = () => { try { return window.localStorage.getItem(LABELLING_KEY) === 'on'; } catch { return false; } };

export function useLabellingMode() {
  const [on, setOn] = useState(false);
  useEffect(() => {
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
  return [on, set];
}

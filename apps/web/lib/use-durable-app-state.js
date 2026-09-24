'use client';
import { useEffect, useSyncExternalStore } from 'react';
const empty = Object.freeze({ value: [], ready: false, busy: false });
const subscribeNone = () => () => {};
const getEmpty = () => empty;
export function useDurableAppState(account, key) {
  const controller = account?.durable ? account.getController(key) : null;
  const state = useSyncExternalStore(controller?.subscribe ?? subscribeNone, controller?.getSnapshot ?? getEmpty, getEmpty);
  useEffect(() => { void controller?.start(); }, [controller]);
  return { controller, state, enabled: !!controller,
    submit: (value, observed = state) => controller?.submit(value, observed),
    // Network replay does not lock editors; only a local transaction or a
    // recoverable ambiguous local commit fences new submissions.
    locked: !!controller && (!state.ready || state.busy || !!state.recovery || !!state.decisionInput),
  };
}

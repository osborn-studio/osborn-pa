'use client';
import { useSyncExternalStore } from 'react';
import { useAppStateAccount } from '../components/AppStateAccountBoundary';
const none = () => () => {};
const zero = () => 0;
export function useAppStateDraft(key) {
  const account = useAppStateAccount();
  const memory = account?.durable ? account.drafts : null;
  useSyncExternalStore(memory?.subscribe ?? none, memory?.getVersion ?? zero, zero);
  return { value: memory?.get(key), memory,
    set: value => memory?.set(key, value), clear: () => memory?.clear(key) };
}

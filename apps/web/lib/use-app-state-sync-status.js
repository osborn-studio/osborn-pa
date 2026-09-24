'use client';

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

const MESSAGES = {
  loading: "正在加载云端数据…",
  pending: "云同步中…",
  failed: "云同步未完成，请检查登录或网络",
  synced: "云同步已完成",
};

// Observes outcomes only; it neither changes lists nor retries/serializes writes.
export function useAppStateSyncStatus(account = null, key = null) {
  const subscribe = useCallback(fn => account?.session?.subscribe(key, fn) ?? (() => {}), [account, key]);
  const snapshot = useCallback(() => account?.isCurrent() ? account.session?.getStatus(key) ?? null : null, [account, key]);
  const upgrade = useSyncExternalStore(subscribe, snapshot, () => null);
  const [syncStatus, setSyncStatus] = useState("loading");
  const generation = useRef(0);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generation.current += 1; // Also invalidates callbacks across StrictMode replay.
    };
  }, []);

  // Call at user intent, before scheduling state/effect work. An older promise
  // must not report success in the gap before the new write effect starts.
  const beginSync = useCallback((phase = "pending") => {
    const current = ++generation.current;
    if (mounted.current) setSyncStatus(phase);
    return (succeeded) => {
      if (mounted.current && current === generation.current) {
        setSyncStatus(succeeded === true ? "synced" : "failed");
      }
    };
  }, []);

  return { syncStatus: upgrade || syncStatus, syncMessage: upgrade ? '云端保存被拒绝，需要兼容版本' : MESSAGES[syncStatus], beginSync };
}

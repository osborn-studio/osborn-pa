'use client';

import { useCallback, useEffect, useRef, useState } from "react";

const MESSAGES = {
  loading: "正在加载云端数据…",
  pending: "云同步中…",
  failed: "云同步未完成，请检查登录或网络",
  synced: "云同步已完成",
};

// Observes outcomes only; it neither changes lists nor retries/serializes writes.
export function useAppStateSyncStatus() {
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

  return { syncStatus, syncMessage: MESSAGES[syncStatus], beginSync };
}

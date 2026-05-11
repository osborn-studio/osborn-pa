'use client';
// apps/web/components/PowerSyncBoot.jsx
// Phase E-4 — opens the PowerSync stream on app load when the
// NEXT_PUBLIC_POWERSYNC_ENABLED flag is true.
//
// Renders nothing. Logs the connection result so we can diagnose from
// DevTools without a UI panel. Phase E-5 will add a visible status pill
// next to SyncStatus.

import { useEffect } from 'react';
import { ensurePowerSyncConnected } from '../lib/local/powersync.js';
import { hasPowerSyncConfig, getPowerSyncUrl } from '../lib/local/powersync-config.js';

export default function PowerSyncBoot() {
  useEffect(() => {
    let cancelled = false;
    if (!hasPowerSyncConfig()) return;

    (async () => {
      const url = getPowerSyncUrl();
      console.info('[powersync-boot] connecting to', url);
      const result = await ensurePowerSyncConnected();
      if (cancelled) return;
      if (result.ok) {
        console.info('[powersync-boot] connected', url);
      } else {
        console.warn('[powersync-boot] not connected:', result.reason, result.error || '');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  return null;
}

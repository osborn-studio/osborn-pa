// apps/web/lib/local/powersync-config.js
// Phase E-4 — feature flag + endpoint resolution for the @powersync/web client.
//
// Default OFF: nothing in production behaves differently until Osborn
// explicitly sets NEXT_PUBLIC_POWERSYNC_ENABLED=true in the Vercel env.
// The Dev instance URL ships in .env.example for local testing.

export const POWERSYNC_FLAG = 'NEXT_PUBLIC_POWERSYNC_ENABLED';
export const POWERSYNC_URL_VAR = 'NEXT_PUBLIC_POWERSYNC_URL';

export function isPowerSyncEnabled() {
  const flag = process.env[POWERSYNC_FLAG];
  return typeof flag === 'string' && flag.toLowerCase() === 'true';
}

export function getPowerSyncUrl() {
  return process.env[POWERSYNC_URL_VAR] || '';
}

export function hasPowerSyncConfig() {
  return isPowerSyncEnabled() && Boolean(getPowerSyncUrl());
}

// Token endpoint on humaner.me — the server route mints a Supabase-signed
// JWT scoped to the single user `osborn`. The Connector calls this from
// `fetchCredentials()`. Keep relative so dev/prod both work without env.
export const POWERSYNC_TOKEN_ENDPOINT = '/api/powersync-token';

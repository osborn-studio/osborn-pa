// Source-level guards for /settings/channels (P0-e §3.4 D): the page talks to the binding only
// through the three signed-in RPCs, never reads the server-only tables, and is reachable from the
// account page. The migration keeps channel_identities read-only for clients.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { settingsDirectory } from '../app/api/lib/settings/directory.js';
const appRoot = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const read = (rel) => readFileSync(resolve(appRoot, rel), 'utf8');

describe('/settings/channels', () => {
  it('uses only the signed-in binding RPCs', () => {
    const page = read('app/settings/channels/page.js');
    expect(page).toMatch(/^'use client';/m);
    expect(page).toMatch(/rpc\('channel_binding_status', \{ p_channel: CHANNEL \}\)/);
    expect(page).toMatch(/rpc\('channel_link_begin', \{ p_channel: CHANNEL \}\)/);
    expect(page).toMatch(/rpc\('channel_unbind', \{ p_channel: CHANNEL \}\)/);
    expect(page).toMatch(/const CHANNEL = 'telegram';/);
    expect(page).not.toMatch(/from\(['"]channel_(binding|identities|link_nonce)['"]\)/);
    expect(page).not.toMatch(/channel_link_complete|admin_bind_channel|channel_binding_for|feature_grant_users/);
    // The one-time command is built from the nonce returned once and never persisted client-side.
    expect(page).toMatch(/`\/link \$\{data\.nonce\}`/);
    expect(page).not.toMatch(/localStorage|sessionStorage|document\.cookie/);
    // The link completes in Telegram: the page polls while a code is pending, refreshes on focus,
    // and clears the one-time command once verified or expired.
    expect(page).toMatch(/setInterval\(/);
    expect(page).toMatch(/addEventListener\('focus', refresh\)/);
    expect(page).toMatch(/addEventListener\('visibilitychange', refresh\)/);
    expect(page).toMatch(/if \(next\?\.verified_at\) setLink\(null\);/);
    expect(page).toMatch(/Date\.now\(\) > expiresAt\) \{ setLink\(null\)/);
  });
  it('is reached from the settings hub "connect" group (not the account page) and registered in the i18n guard with keys in both catalogs', () => {
    const connect = settingsDirectory({ userId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', env: {}, sourceSettingsEnabled: () => false }).find(g => g.key === 'connect');
    expect(connect.rows.map(r => r.href)).toContain('/settings/channels');
    expect(read('app/settings/account/page.js')).not.toMatch(/\/settings\/channels/);
    expect(read('app/settings/channels/page.js')).toMatch(/SettingsPageHeader/);
    expect(read('app/settings/channels/page.js')).not.toMatch(/href="\/settings\/account"/);
    expect(read('__tests__/i18n-foundation.test.js')).toMatch(/"app\/settings\/channels\/page\.js"/);
    for (const locale of ['zh-CN', 'en']) {
      const settings = JSON.parse(read(`messages/${locale}.json`)).settings;
      for (const key of ['channelsTitle', 'bindTelegram', 'unbindTelegram', 'linkInstructions', 'telegramBound', 'telegramNotBound', 'linkExpires']) expect(settings[key], `${locale}.settings.${key}`).toBeTruthy();
    }
  });
  it('migration takes client writes off channel_identities and exposes exactly the intended RPC surface', () => {
    const sql = read('../../supabase/migrations/20261011120000_channel_binding.sql');
    expect(sql).toMatch(/REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public\.channel_identities FROM authenticated;/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.channel_link_begin\(text\) TO authenticated;/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.channel_link_complete\(text, text, text\) TO service_role;/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.channel_binding_for\(uuid, text\) TO service_role;/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.feature_grant_users\(text\) TO service_role;/);
    expect(sql).toMatch(/REVOKE ALL ON public\.channel_binding FROM PUBLIC, anon, authenticated, service_role;/);
    expect(sql).toMatch(/UPDATE public\.channel_link_nonce n SET used_at = now\(\)\s+WHERE n\.nonce_hash = v_hash AND n\.channel = p_channel AND n\.used_at IS NULL AND n\.expires_at > now\(\)\s+RETURNING n\.user_id INTO v_user;/);
    expect(sql).toMatch(/interval '10 minutes'/);
    expect(read('../../.github/workflows/knowledge-reader.yml')).toMatch(/test-user-spend-db\.mjs\n\s+- name: Channel binding PostgreSQL gates\n\s+run: node apps\/web\/scripts\/test-channel-binding-db\.mjs/);
  });
});

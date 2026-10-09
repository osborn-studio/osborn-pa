// __tests__/owner-integration-callers.test.js — P0-c: every server-to-server "act as the owner"
// call carries the owner_integration bearer (OWNER_INTEGRATION_TOKEN, else INTEGRATION_TOKEN) and
// never the public INBOX_TOKEN.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tryDirectVaultWrite } from '../app/api/lib/knowledge/legacy-vault-client.js';

const src = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

describe('adapter sources', () => {
  it.each(['app/api/discord/interactions/route.js', 'app/api/feishu/webhook/route.js', 'app/api/webhook/route.js'])('%s no longer reads INBOX_TOKEN for downstream calls', rel => {
    const text = src(rel);
    expect(text).not.toMatch(/process\.env\.INBOX_TOKEN/);
    expect(text).not.toMatch(/process\.env\.INTEGRATION_TOKEN/);
    expect(text).toMatch(/owner-integration\.js/);
  });
  it('discord and feishu send the owner bearer on every downstream fetch', () => {
    for (const rel of ['app/api/discord/interactions/route.js', 'app/api/feishu/webhook/route.js']) {
      const text = src(rel);
      const internal = text.match(/\$\{appUrl\}\/api\/[a-z-]+/g) ?? [];
      expect(internal.length).toBeGreaterThan(0);
      expect((text.match(/Authorization: ownerIntegrationAuthorization\(\)/g) ?? []).length).toBe(internal.length);
    }
  });
});

describe('legacy vault writer bearer', () => {
  let fetchMock;
  beforeEach(() => {
    fetchMock = vi.fn().mockResolvedValue({ ok: true }); vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('INTEGRATION_TOKEN', 'legacy-private'); vi.stubEnv('INBOX_TOKEN', 'public'); vi.stubEnv('NEXT_PUBLIC_INBOX_TOKEN', 'public');
    vi.stubEnv('OWNER_INTEGRATION_TOKEN', '');
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  it('uses INTEGRATION_TOKEN when no owner principal token is set', async () => {
    expect(await tryDirectVaultWrite('00-inbox/a.md', '# a')).toEqual({ written: true });
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe('Bearer legacy-private');
  });
  it('prefers OWNER_INTEGRATION_TOKEN', async () => {
    vi.stubEnv('OWNER_INTEGRATION_TOKEN', 'owner-principal');
    await tryDirectVaultWrite('00-inbox/a.md', '# a');
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe('Bearer owner-principal');
  });
  it('still refuses a private value that equals the public inbox token', async () => {
    vi.stubEnv('OWNER_INTEGRATION_TOKEN', 'public');
    expect(await tryDirectVaultWrite('00-inbox/a.md', '# a')).toMatchObject({ written: false, blockedReason: 'private_writer_unavailable' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

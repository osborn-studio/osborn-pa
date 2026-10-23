import { describe, it, expect } from 'vitest';
import { settingsDirectory, settingsLinks } from '../app/api/lib/settings/directory.js';

const OWNER = '9f250d89-20be-47bc-9e69-2d8e64ee88e9', B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const env = { OWNER_USER_ID: OWNER };
const shape = groups => groups.map(g => [g.key, g.rows.map(r => r.key)]);

describe('settings directory (groups rendered on /settings)', () => {
  it('owner: three groups, the owner-only users row under account, the knowledge group with the owner-only LLM row and sources', () => {
    const groups = settingsDirectory({ userId: OWNER, env, sourceSettingsEnabled: () => true });
    expect(shape(groups)).toEqual([
      ['account', ['profile', 'security', 'users']],
      ['connect', ['channels', 'clipper', 'agents']],
      ['knowledge', ['llm', 'sources']],
    ]);
    const rows = Object.fromEntries(groups.flatMap(g => g.rows).map(r => [r.key, r]));
    expect(rows.profile.href).toBe('/settings/account#profile');
    expect(rows.security.href).toBe('/settings/account#security');
    expect(rows.channels.href).toBe('/settings/channels');
    expect(rows.clipper.href).toBe('/settings/clipper');
    expect(rows.agents).toEqual({ key: 'agents', href: '/settings/agents' });
    expect(rows.llm).toMatchObject({ href: '/settings/llm', ownerOnly: true });
    expect(rows.users).toMatchObject({ href: '/settings/users', ownerOnly: true });
    expect(rows.sources).toMatchObject({ href: '/settings/sources' });
    expect(rows.sources.ownerOnly).toBeFalsy();
  });
  it('second user: two groups and never the LLM row; the knowledge group appears only when sources are allowed', () => {
    expect(shape(settingsDirectory({ userId: B, env, sourceSettingsEnabled: () => false }))).toEqual([
      ['account', ['profile', 'security']],
      ['connect', ['channels', 'clipper', 'agents']],
    ]);
    expect(shape(settingsDirectory({ userId: B, env, sourceSettingsEnabled: id => id === B }))).toEqual([
      ['account', ['profile', 'security']],
      ['connect', ['channels', 'clipper', 'agents']],
      ['knowledge', ['sources']],
    ]);
  });
  it('fails closed without a configured owner or a signed-in user', () => {
    expect(shape(settingsDirectory({ userId: OWNER, env: {}, sourceSettingsEnabled: () => true }))).toEqual([
      ['account', ['profile', 'security']],
      ['connect', ['channels', 'clipper', 'agents']],
      ['knowledge', ['sources']],
    ]);
    expect(settingsDirectory({ userId: null, env, sourceSettingsEnabled: () => true })).toEqual([]);
    expect(settingsDirectory({ userId: '', env, sourceSettingsEnabled: () => true })).toEqual([]);
  });
  it('accepts the owner id in any UUID spelling (same rule as isOwnerUser)', () => {
    for (const owner of [OWNER.toUpperCase(), ` ${OWNER} `]) {
      const groups = settingsDirectory({ userId: OWNER, env: { OWNER_USER_ID: owner }, sourceSettingsEnabled: () => false });
      expect(shape(groups).at(-1)).toEqual(['knowledge', ['llm']]);
      expect(shape(groups)[0]).toEqual(['account', ['profile', 'security', 'users']]);
    }
  });
  it('derives the flat link list from the groups', () => {
    expect(settingsLinks({ userId: B, env, sourceSettingsEnabled: () => false }).map(l => l.href))
      .toEqual(['/settings/account#profile', '/settings/account#security', '/settings/channels', '/settings/clipper', '/settings/agents']);
    expect(settingsLinks({ userId: null, env })).toEqual([]);
  });
});

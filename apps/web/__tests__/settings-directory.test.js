import { describe, it, expect } from 'vitest';
import { settingsDirectory } from '../app/api/lib/settings/directory.js';

const OWNER = '9f250d89-20be-47bc-9e69-2d8e64ee88e9', B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const env = { OWNER_USER_ID: OWNER };
describe('settings directory (entry points on /settings/account)', () => {
  it('owner sees clipper tokens, source settings (when the flag allows) and the LLM page', () => {
    expect(settingsDirectory({ userId: OWNER, env, sourceSettingsEnabled: () => true }).map(l => l.key)).toEqual(['clipper', 'sources', 'llm']);
    expect(settingsDirectory({ userId: OWNER, env, sourceSettingsEnabled: () => true }).find(l => l.key === 'llm').href).toBe('/settings/llm');
  });
  it('a second user never gets the owner-only LLM link, and no sources link unless the flag allows them', () => {
    expect(settingsDirectory({ userId: B, env, sourceSettingsEnabled: () => false }).map(l => l.key)).toEqual(['clipper']);
    expect(settingsDirectory({ userId: B, env, sourceSettingsEnabled: id => id === B }).map(l => l.key)).toEqual(['clipper', 'sources']);
  });
  it('fails closed without a configured owner or a signed-in user', () => {
    expect(settingsDirectory({ userId: OWNER, env: {}, sourceSettingsEnabled: () => true }).map(l => l.key)).toEqual(['clipper', 'sources']);
    expect(settingsDirectory({ userId: null, env, sourceSettingsEnabled: () => true })).toEqual([]);
  });
});

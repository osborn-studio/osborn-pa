// Feature flags (second-user design §3.1/§3.2, plan P0-b1 §4): one `owner | allowlist` semantic for
// the eight flags that only ever had the value 'owner' in production. With the production value the
// answer is unchanged: only the owner passes. 'allowlist' admits an env UUID list or a feature grant.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { FEATURES, FEATURE_FLAGS, featureEnabled, featureGranted, flagAllowlist, flagMode } from '../app/api/lib/auth/feature-flag.js';
import { __resetFeatureCache } from '../app/api/lib/auth/feature-grant.js';

const OWNER = '9f250d89-20be-47bc-9e69-2d8e64ee88e9';
const B = randomUUID(), C = randomUUID();
const EXPECTED = {
  BRAIN_MACHINE_ENABLED: 'brain_machine', BRAIN_READING_ENABLED: 'brain_reading', BRAIN_DAILY_LOOP_ENABLED: 'brain_daily_loop',
  BRAIN_DAILY_AUTOMATION: 'brain_daily_automation', BRAIN_AUTO_ANALYSIS: 'brain_auto_analysis',
  BRAIN_POLICY_CONTROL_ENABLED: 'brain_policy_control', BRAIN_JEV_GRANTS_ENABLED: 'brain_jev_grants', KNOWLEDGE_DIGEST_V2: 'knowledge_digest', KNOWLEDGE_READER_V2: 'knowledge_reader',
};
const on = (flag) => FEATURE_FLAGS[flag].on ?? 'owner';
const grants = (table) => ({ hasFeature: vi.fn(async (user, feature) => table.some(([u, f]) => u === user && f === feature)) });
beforeEach(() => __resetFeatureCache());
afterEach(() => vi.restoreAllMocks());

it('maps exactly the eight owner-only flags and KNOWLEDGE_READER_V2 to their §3.1 feature names', () => {
  expect(Object.fromEntries(Object.entries(FEATURE_FLAGS).map(([flag, def]) => [flag, def.feature]))).toEqual(EXPECTED);
  expect(FEATURE_FLAGS.BRAIN_AUTO_ANALYSIS.on).toBe('ima'); // the standing authorization's value (owner decision 2026-09-28)
  expect(Object.values(FEATURE_FLAGS).filter((def) => def.on !== undefined)).toHaveLength(1);
});

for (const flag of Object.keys(EXPECTED)) {
  it(`${flag}: value ${on(flag)} admits only the owner; value allowlist admits grant holders`, async () => {
    const env = { [flag]: on(flag), OWNER_USER_ID: OWNER };
    const deps = grants([[B, EXPECTED[flag]]]);
    expect(await featureEnabled(flag, OWNER, env, deps)).toBe(true);
    expect(await featureEnabled(flag, OWNER.toUpperCase(), env, deps)).toBe(true);
    expect(await featureEnabled(flag, B, env, deps)).toBe(false);
    expect(deps.hasFeature).not.toHaveBeenCalled(); // owner mode never queries the database
    const allow = { [flag]: 'allowlist', OWNER_USER_ID: OWNER };
    expect(await featureEnabled(flag, B, allow, deps)).toBe(true);
    expect(deps.hasFeature).toHaveBeenCalledWith(B, EXPECTED[flag]);
    expect(await featureEnabled(flag, C, allow, deps)).toBe(false);
    expect(await featureEnabled(flag, OWNER, allow, deps)).toBe(false); // the owner is admitted by grant, not by name
  });
}

it('allowlist mode also admits the env UUID list without touching the database', async () => {
  const deps = grants([]);
  const env = { BRAIN_READING_ENABLED: 'allowlist', BRAIN_READING_ENABLED_ALLOWLIST: ` ${B.toUpperCase()} , ,${C}`, OWNER_USER_ID: OWNER };
  expect(await featureEnabled('BRAIN_READING_ENABLED', B, env, deps)).toBe(true);
  expect(await featureEnabled('BRAIN_READING_ENABLED', C, env, deps)).toBe(true);
  expect(deps.hasFeature).not.toHaveBeenCalled();
  expect(await featureEnabled('BRAIN_READING_ENABLED', OWNER, env, deps)).toBe(false);
  expect(deps.hasFeature).toHaveBeenCalledTimes(1);
});

it('unset or empty: only KNOWLEDGE_READER_V2 (grant_fallback) defers to the grant; every other flag admits nobody', async () => {
  expect(Object.entries(FEATURE_FLAGS).filter(([, def]) => def.grant_fallback).map(([flag]) => flag)).toEqual(['KNOWLEDGE_READER_V2']);
  for (const flag of Object.keys(EXPECTED)) {
    const deps = grants([[OWNER, EXPECTED[flag]], [B, EXPECTED[flag]], [C, 'translate']]);
    for (const value of [undefined, '']) {
      const env = { OWNER_USER_ID: OWNER, NODE_ENV: 'production', ...(value === undefined ? {} : { [flag]: value }) };
      const fallback = flag === 'KNOWLEDGE_READER_V2';
      expect(await featureEnabled(flag, OWNER, env, deps)).toBe(fallback);
      expect(await featureEnabled(flag, B, env, deps)).toBe(fallback);
      expect(await featureEnabled(flag, C, env, deps)).toBe(false);
      expect(await featureEnabled(flag, OWNER, { ...env, OWNER_USER_ID: undefined }, deps)).toBe(fallback); // by grant, not by name
      expect(await featureEnabled(flag, 'not-a-uuid', env, deps)).toBe(false);
      expect(flagMode(flag, env)).toBeNull();
    }
    if (flag !== 'KNOWLEDGE_READER_V2') expect(deps.hasFeature).not.toHaveBeenCalled();
    expect(await featureEnabled(flag, OWNER, { OWNER_USER_ID: OWNER }, grants([]))).toBe(false);
  }
  expect(await featureEnabled('KNOWLEDGE_READER_V2', B, {}, { hasFeature: async () => { throw new Error('db down'); } })).toBe(false);
});

it('any other non-empty value, an unknown flag, a missing owner or a malformed user fails closed', async () => {
  const deps = grants([[B, 'brain_machine'], [OWNER, 'brain_machine']]);
  for (const value of ['on', 'off', 'true', 'Owner', 'ima']) {
    expect(await featureEnabled('BRAIN_MACHINE_ENABLED', OWNER, { BRAIN_MACHINE_ENABLED: value, OWNER_USER_ID: OWNER }, deps)).toBe(false);
    expect(await featureEnabled('BRAIN_MACHINE_ENABLED', B, { BRAIN_MACHINE_ENABLED: value, OWNER_USER_ID: OWNER }, deps)).toBe(false);
    expect(flagMode('BRAIN_MACHINE_ENABLED', { BRAIN_MACHINE_ENABLED: value })).toBeNull();
  }
  expect(flagMode('BRAIN_MACHINE_ENABLED', { BRAIN_MACHINE_ENABLED: 'owner' })).toBe('owner');
  expect(flagMode('BRAIN_MACHINE_ENABLED', { BRAIN_MACHINE_ENABLED: 'allowlist' })).toBe('allowlist');
  expect(flagMode('BRAIN_AUTO_ANALYSIS', { BRAIN_AUTO_ANALYSIS: 'owner' })).toBeNull();
  expect(flagMode('BRAIN_AUTO_ANALYSIS', { BRAIN_AUTO_ANALYSIS: 'ima' })).toBe('owner');
  expect(flagMode('NOT_A_FLAG', { NOT_A_FLAG: 'owner' })).toBeNull();
  expect(await featureEnabled('NOT_A_FLAG', OWNER, { NOT_A_FLAG: 'owner', OWNER_USER_ID: OWNER }, deps)).toBe(false);
  expect(await featureEnabled('BRAIN_MACHINE_ENABLED', OWNER, { BRAIN_MACHINE_ENABLED: 'owner' }, deps)).toBe(false);
  expect(await featureEnabled('BRAIN_MACHINE_ENABLED', undefined, { BRAIN_MACHINE_ENABLED: 'owner' }, deps)).toBe(false);
  for (const bad of [null, undefined, '', 'owner', 'u', 42]) {
    expect(await featureEnabled('BRAIN_MACHINE_ENABLED', bad, { BRAIN_MACHINE_ENABLED: 'allowlist', OWNER_USER_ID: OWNER }, deps)).toBe(false);
  }
  expect(deps.hasFeature).not.toHaveBeenCalled();
  const throwing = { hasFeature: vi.fn(async () => { throw new Error('db down'); }) };
  expect(await featureEnabled('BRAIN_MACHINE_ENABLED', B, { BRAIN_MACHINE_ENABLED: 'allowlist' }, throwing)).toBe(false);
});

it('the default grant lookup goes through has_feature on the service client', async () => {
  const rpc = vi.fn(async () => ({ data: true, error: null }));
  const getDb = () => ({ rpc });
  expect(await featureEnabled('KNOWLEDGE_DIGEST_V2', B, { KNOWLEDGE_DIGEST_V2: 'allowlist' }, { getDb })).toBe(true);
  expect(rpc).toHaveBeenCalledWith('has_feature', { p_user: B, p_feature: 'knowledge_digest' });
  expect(await featureEnabled('KNOWLEDGE_DIGEST_V2', C, { KNOWLEDGE_DIGEST_V2: 'allowlist' }, { getDb: () => { throw new Error('no service key'); } })).toBe(false);
});

it('every flag maps to a §3.1 feature, and FEATURES is the reviewed 18-item bootstrap set', () => {
  expect(FEATURES).toHaveLength(18);
  for (const def of Object.values(FEATURE_FLAGS)) expect(FEATURES).toContain(def.feature);
  expect(FEATURES).toEqual(expect.arrayContaining(['translate', 'digest', 'knowledge_reader', 'life_completion']));
});

it('KNOWLEDGE_READER_V2 keeps its legacy allowlist name and its development/test-only on mode', async () => {
  const deps = grants([]);
  const env = { KNOWLEDGE_READER_V2: 'allowlist', KNOWLEDGE_READER_ALLOWLIST: B, KNOWLEDGE_READER_V2_ALLOWLIST: C, OWNER_USER_ID: OWNER };
  expect(flagAllowlist('KNOWLEDGE_READER_V2', env)).toEqual([B]);
  expect(await featureEnabled('KNOWLEDGE_READER_V2', B, env, deps)).toBe(true);
  expect(await featureEnabled('KNOWLEDGE_READER_V2', C, env, deps)).toBe(false);
  for (const NODE_ENV of ['development', 'test']) {
    expect(flagMode('KNOWLEDGE_READER_V2', { KNOWLEDGE_READER_V2: 'on', NODE_ENV })).toBe('on');
    expect(await featureEnabled('KNOWLEDGE_READER_V2', C, { KNOWLEDGE_READER_V2: 'on', NODE_ENV }, deps)).toBe(true);
    expect(await featureEnabled('KNOWLEDGE_READER_V2', 'nope', { KNOWLEDGE_READER_V2: 'on', NODE_ENV }, deps)).toBe(false);
  }
  for (const NODE_ENV of ['production', '', undefined]) {
    expect(await featureEnabled('KNOWLEDGE_READER_V2', OWNER, { KNOWLEDGE_READER_V2: 'on', NODE_ENV, OWNER_USER_ID: OWNER }, deps)).toBe(false);
  }
  // 'on' is not a value for the owner-only flags, even in test.
  expect(flagMode('BRAIN_MACHINE_ENABLED', { BRAIN_MACHINE_ENABLED: 'on', NODE_ENV: 'test' })).toBeNull();
  expect(deps.hasFeature.mock.calls).toEqual([[C, 'knowledge_reader']]); // only the unlisted allowlist-mode caller
});

it('featureGranted is grant-only: the owner passes by grant, unknown features and bad ids fail closed', async () => {
  const deps = grants([[OWNER, 'translate'], [B, 'digest']]);
  expect(await featureGranted('translate', OWNER, deps)).toBe(true);
  expect(await featureGranted('digest', OWNER, deps)).toBe(false);
  expect(await featureGranted('digest', B.toUpperCase(), deps)).toBe(true);
  expect(await featureGranted('translate', C, deps)).toBe(false);
  const calls = deps.hasFeature.mock.calls.length;
  expect(await featureGranted('not_a_feature', OWNER, deps)).toBe(false);
  expect(await featureGranted('translate', 'owner', deps)).toBe(false);
  expect(deps.hasFeature).toHaveBeenCalledTimes(calls);
  expect(await featureGranted('translate', B, { hasFeature: async () => { throw new Error('db down'); } })).toBe(false);
  const rpc = vi.fn(async () => ({ data: true, error: null }));
  expect(await featureGranted('translate', B, { getDb: () => ({ rpc }) })).toBe(true);
  expect(rpc).toHaveBeenCalledWith('has_feature', { p_user: B, p_feature: 'translate' });
});

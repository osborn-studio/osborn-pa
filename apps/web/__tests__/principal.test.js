// Unified principal representation (second-user design §3.2, plan P0-b1 §1): the vocabulary routes
// authorize on (principal_type, kind), the audit-only provenance, and the derivation of the legacy
// `source` string so no existing caller sees a different {userId, source}.
import { expect, it } from 'vitest';
import {
  LEGACY_KINDS, NO_PRINCIPAL, PRINCIPAL_TYPES, PROVENANCES, apiTokenPrincipal, legacyPrincipal,
  principalSource, resolution, servicePrincipal, sessionPrincipal,
} from '../app/api/lib/auth/principal.js';
import * as principalModule from '../app/api/lib/auth/principal.js';
import { OBSERVED_PROVENANCES } from '../app/api/lib/auth/principal-observation.js';

const OWNER = '9f250d89-20be-47bc-9e69-2d8e64ee88e9';

it('fixes the vocabulary; every observed provenance is one that resolve-user can produce', () => {
  expect(PRINCIPAL_TYPES).toEqual(['session', 'api_token', 'service_principal', 'legacy']);
  expect(LEGACY_KINDS).toEqual(['inbox', 'integration', 'cron', 'ima_connector']);
  expect(PROVENANCES).toEqual(['native', 'legacy_inbox', 'legacy_integration', 'legacy_cron', 'legacy_ima', 'legacy_brain_worker']);
  expect(PROVENANCES.filter((p) => p !== 'native')).toEqual([...OBSERVED_PROVENANCES]);
  expect(NO_PRINCIPAL).toEqual({ principal_type: null, kind: null, user_id: null, provenance: null });
  expect(Object.isFrozen(NO_PRINCIPAL)).toBe(true);
});

it('derives exactly the source strings callers consumed before P0-b1', () => {
  expect(principalSource(sessionPrincipal(OWNER))).toBe('session');
  expect(principalSource(legacyPrincipal(OWNER, 'inbox'))).toBe('inbox_token');
  expect(principalSource(legacyPrincipal(OWNER, 'integration'))).toBe('integration_token');
  expect(principalSource(legacyPrincipal(OWNER, 'cron'))).toBe('cron');
  expect(principalSource(legacyPrincipal(OWNER, 'ima_connector'))).toBe('ima_connector');
  expect(principalSource(apiTokenPrincipal(OWNER, 'clipper'))).toBe('api_token');
  expect(principalSource(servicePrincipal(OWNER, 'owner_integration'))).toBe('service_principal');
  expect(principalSource(NO_PRINCIPAL)).toBeNull();
  expect(principalSource(null)).toBeNull();
  expect(principalSource({ principal_type: 'legacy', kind: 'nope', provenance: 'legacy_inbox' })).toBeNull();
});

it('legacy principals carry their retirement provenance; an unknown legacy kind is a programming error', () => {
  expect(legacyPrincipal(OWNER, 'inbox')).toEqual({ principal_type: 'legacy', kind: 'inbox', user_id: OWNER, provenance: 'legacy_inbox' });
  expect(legacyPrincipal(OWNER, 'integration').provenance).toBe('legacy_integration');
  expect(legacyPrincipal(OWNER, 'cron').provenance).toBe('legacy_cron');
  expect(legacyPrincipal(OWNER, 'ima_connector').provenance).toBe('legacy_ima');
  expect(() => legacyPrincipal(OWNER, 'owner_fallback')).toThrow(/LEGACY_KIND_INVALID/);
  expect(() => legacyPrincipal(OWNER, undefined)).toThrow(/LEGACY_KIND_INVALID/);
  for (const p of [sessionPrincipal(OWNER), apiTokenPrincipal(OWNER, 'bot'), servicePrincipal(OWNER, 'brain_worker')]) {
    expect(p.provenance).toBe('native');
    expect(Object.isFrozen(p)).toBe(true);
  }
  expect(apiTokenPrincipal(OWNER, undefined).kind).toBeNull();
});

it('resolution() is {userId, source} plus the principal, and nothing else', () => {
  expect(resolution(legacyPrincipal(OWNER, 'inbox'))).toEqual({ userId: OWNER, source: 'inbox_token', principal: legacyPrincipal(OWNER, 'inbox') });
  expect(resolution(NO_PRINCIPAL)).toEqual({ userId: null, source: null, principal: NO_PRINCIPAL });
  expect(Object.keys(resolution(sessionPrincipal(OWNER)))).toEqual(['userId', 'source', 'principal']);
});

it('P0-b2: there is no owner-fallback principal (I1)', () => {
  expect(principalModule.ownerFallbackPrincipal).toBeUndefined();
  expect(principalSource({ principal_type: 'legacy', kind: null, user_id: OWNER, provenance: 'owner_fallback' })).toBeNull();
});

// __tests__/powersync-config.test.js
// Phase E-4 — verify the feature-flag helper. Default OFF unless the
// env var is exactly "true" (case-insensitive); URL passes through
// unchanged; combined helper hasPowerSyncConfig returns false if either
// the flag or URL is absent.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

let saved;
let mod;

beforeEach(async () => {
  saved = {
    NEXT_PUBLIC_POWERSYNC_ENABLED: process.env.NEXT_PUBLIC_POWERSYNC_ENABLED,
    NEXT_PUBLIC_POWERSYNC_URL: process.env.NEXT_PUBLIC_POWERSYNC_URL,
  };
  delete process.env.NEXT_PUBLIC_POWERSYNC_ENABLED;
  delete process.env.NEXT_PUBLIC_POWERSYNC_URL;
  mod = await import('../lib/local/powersync-config.js');
});

afterEach(() => {
  for (const k of Object.keys(saved)) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe('isPowerSyncEnabled', () => {
  it('returns false when env is unset', () => {
    expect(mod.isPowerSyncEnabled()).toBe(false);
  });

  it('returns false for the literal string "false"', () => {
    process.env.NEXT_PUBLIC_POWERSYNC_ENABLED = 'false';
    expect(mod.isPowerSyncEnabled()).toBe(false);
  });

  it('returns true for "true"', () => {
    process.env.NEXT_PUBLIC_POWERSYNC_ENABLED = 'true';
    expect(mod.isPowerSyncEnabled()).toBe(true);
  });

  it('is case-insensitive', () => {
    process.env.NEXT_PUBLIC_POWERSYNC_ENABLED = 'TRUE';
    expect(mod.isPowerSyncEnabled()).toBe(true);
    process.env.NEXT_PUBLIC_POWERSYNC_ENABLED = 'True';
    expect(mod.isPowerSyncEnabled()).toBe(true);
  });

  it('returns false for other truthy strings', () => {
    process.env.NEXT_PUBLIC_POWERSYNC_ENABLED = '1';
    expect(mod.isPowerSyncEnabled()).toBe(false);
    process.env.NEXT_PUBLIC_POWERSYNC_ENABLED = 'yes';
    expect(mod.isPowerSyncEnabled()).toBe(false);
  });
});

describe('hasPowerSyncConfig', () => {
  it('false when flag off, regardless of URL', () => {
    process.env.NEXT_PUBLIC_POWERSYNC_URL = 'https://example.powersync.journeyapps.com';
    expect(mod.hasPowerSyncConfig()).toBe(false);
  });

  it('false when flag on but URL empty', () => {
    process.env.NEXT_PUBLIC_POWERSYNC_ENABLED = 'true';
    expect(mod.hasPowerSyncConfig()).toBe(false);
  });

  it('true when both set', () => {
    process.env.NEXT_PUBLIC_POWERSYNC_ENABLED = 'true';
    process.env.NEXT_PUBLIC_POWERSYNC_URL = 'https://example.powersync.journeyapps.com';
    expect(mod.hasPowerSyncConfig()).toBe(true);
  });
});

describe('getPowerSyncUrl', () => {
  it('returns the env value verbatim', () => {
    process.env.NEXT_PUBLIC_POWERSYNC_URL = 'https://6a00f8778d064eb85ee9f9ee.powersync.journeyapps.com';
    expect(mod.getPowerSyncUrl()).toBe('https://6a00f8778d064eb85ee9f9ee.powersync.journeyapps.com');
  });

  it('returns empty string when unset', () => {
    expect(mod.getPowerSyncUrl()).toBe('');
  });
});

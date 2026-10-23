// W1: the one-time temporary password generator and its fingerprint (app/api/lib/invite/temp-password.js).
import { describe, it, expect } from 'vitest';
import { generateTemporaryPassword, passwordCheck, matchesPasswordCheck, TEMP_PASSWORD_LENGTH } from '../app/api/lib/invite/temp-password.js';

describe('generateTemporaryPassword', () => {
  it('is 14 characters with upper, lower and digit, without ambiguous glyphs', () => {
    expect(TEMP_PASSWORD_LENGTH).toBe(14);
    for (let i = 0; i < 300; i += 1) {
      const p = generateTemporaryPassword();
      expect(p).toHaveLength(14);
      expect(p).toMatch(/[A-Z]/); expect(p).toMatch(/[a-z]/); expect(p).toMatch(/[0-9]/);
      expect(p).not.toMatch(/[0OolI1\s]/);
    }
  });
  it('is random per call', () => {
    const seen = new Set(Array.from({ length: 200 }, () => generateTemporaryPassword()));
    expect(seen.size).toBe(200);
  });
});

describe('passwordCheck', () => {
  it('is a salted fingerprint that matches only the same password and reveals nothing of it', () => {
    const p = generateTemporaryPassword();
    const a = passwordCheck(p); const b = passwordCheck(p);
    expect(a).not.toBe(b);                        // fresh salt each time
    expect(a).not.toContain(p);
    expect(matchesPasswordCheck(a, p)).toBe(true);
    expect(matchesPasswordCheck(b, p)).toBe(true);
    expect(matchesPasswordCheck(a, p + 'x')).toBe(false);
    for (const bad of [undefined, null, '', 'nocolon', ':', 'a:b:c', 42]) expect(matchesPasswordCheck(bad, p)).toBe(false);
  });
});

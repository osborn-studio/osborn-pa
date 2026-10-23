// One-time temporary passwords for /api/admin/invite {action:'temporary_password'} (W1 design §3.3).
// The password itself is never stored; app_metadata.temp_password_check carries a salted SHA-256 fingerprint
// only so POST /api/account/password can refuse "set the temporary password back" (the password has ~80 bits
// of entropy, so the fingerprint is not reversible in practice).
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

export const TEMP_PASSWORD_LENGTH = 14;
// No 0 O o 1 l I: the password is read aloud or retyped from a chat message.
const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWER = 'abcdefghijkmnpqrstuvwxyz';
const DIGIT = '23456789';
const ALL = UPPER + LOWER + DIGIT;
const pick = set => set[randomInt(set.length)];

export function generateTemporaryPassword() {
  const chars = [pick(UPPER), pick(LOWER), pick(DIGIT)];
  while (chars.length < TEMP_PASSWORD_LENGTH) chars.push(pick(ALL));
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

const digest = (salt, password) => createHash('sha256').update(`${salt}|${password}`).digest('hex');

/** '<salt>:<sha256(salt|password)>' */
export function passwordCheck(password) {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${digest(salt, password)}`;
}

export function matchesPasswordCheck(check, password) {
  if (typeof check !== 'string' || typeof password !== 'string') return false;
  const parts = check.split(':');
  if (parts.length !== 2 || !parts[0] || !/^[0-9a-f]{64}$/.test(parts[1])) return false;
  return timingSafeEqual(Buffer.from(digest(parts[0], password)), Buffer.from(parts[1]));
}

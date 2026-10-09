// apps/web/lib/life-horizon-store.js
// Task 8 — Local, versioned storage for the sensitive Life Horizon inputs
// that must never leave the device (design doc §9.1: HealthKit raw data,
// metabolic baseline sensitive fields, local health profile, authorization
// state). Only load/save/reset are exposed. Anything sent to PA Cloud goes
// through life-horizon-adapter.js and is projected through toCloudSummary.
//
// Per-user (design §3.7 / I10): slots live under the signed-in user's durable
// key `osborn-pa:life-horizon:v1:<slot>:keep:<uid>`. They are the only copy, so
// they are never cleared on sign-out; without a session user nothing is read
// or written. The unsuffixed legacy keys are moved by lib/local/legacy-migration.js.

import { durableStorageKey, getScopeUserId } from "./local/scope.js";

const STORAGE_VERSION = 1;
const KEY_PREFIX = "osborn-pa:life-horizon";

const SLOT_KEYS = ["profile", "signals", "authorization"];

function storageKey(slot, runtime = {}) {
  const userId = runtime.userId === undefined ? getScopeUserId() : runtime.userId;
  if (!userId) return null;
  return durableStorageKey(`${KEY_PREFIX}:v${STORAGE_VERSION}:${slot}`, userId);
}

function getStorage(runtime = {}) {
  if (runtime.storage) return runtime.storage;
  if (typeof globalThis !== "undefined" && globalThis.localStorage) {
    return globalThis.localStorage;
  }
  return null;
}

function assertSlot(slot) {
  if (!SLOT_KEYS.includes(slot)) {
    throw new Error(`life-horizon-store: unknown slot "${slot}"`);
  }
}

function decodeEnvelope(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    if (parsed.version !== STORAGE_VERSION) return null;
    return parsed.value === undefined ? null : parsed.value;
  } catch {
    return null;
  }
}

function encodeEnvelope(value) {
  return JSON.stringify({ version: STORAGE_VERSION, value });
}

export function loadSlot(slot, runtime = {}) {
  assertSlot(slot);
  const storage = getStorage(runtime);
  const key = storageKey(slot, runtime);
  if (!storage || !key) return null;
  try {
    return decodeEnvelope(storage.getItem(key));
  } catch {
    return null;
  }
}

export function saveSlot(slot, value, runtime = {}) {
  assertSlot(slot);
  const storage = getStorage(runtime);
  const key = storageKey(slot, runtime);
  if (!storage || !key) return false;
  try {
    storage.setItem(key, encodeEnvelope(value));
    return true;
  } catch {
    return false;
  }
}

export function resetSlot(slot, runtime = {}) {
  assertSlot(slot);
  const storage = getStorage(runtime);
  const key = storageKey(slot, runtime);
  if (!storage || !key) return false;
  try {
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export const LIFE_HORIZON_STORAGE_VERSION = STORAGE_VERSION;
export const LIFE_HORIZON_SLOTS = Object.freeze(SLOT_KEYS.slice());

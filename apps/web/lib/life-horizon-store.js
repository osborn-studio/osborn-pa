// apps/web/lib/life-horizon-store.js
// Task 8 — Local, versioned storage for the sensitive Life Horizon inputs
// that must never leave the device (design doc §9.1: HealthKit raw data,
// metabolic baseline sensitive fields, local health profile, authorization
// state). Only load/save/reset are exposed. Anything sent to PA Cloud goes
// through life-horizon-adapter.js and is projected through toCloudSummary.

const STORAGE_VERSION = 1;
const KEY_PREFIX = "osborn-pa:life-horizon";

const SLOT_KEYS = ["profile", "signals", "authorization"];

function storageKey(slot) {
  return `${KEY_PREFIX}:v${STORAGE_VERSION}:${slot}`;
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
  if (!storage) return null;
  try {
    return decodeEnvelope(storage.getItem(storageKey(slot)));
  } catch {
    return null;
  }
}

export function saveSlot(slot, value, runtime = {}) {
  assertSlot(slot);
  const storage = getStorage(runtime);
  if (!storage) return false;
  try {
    storage.setItem(storageKey(slot), encodeEnvelope(value));
    return true;
  } catch {
    return false;
  }
}

export function resetSlot(slot, runtime = {}) {
  assertSlot(slot);
  const storage = getStorage(runtime);
  if (!storage) return false;
  try {
    storage.removeItem(storageKey(slot));
    return true;
  } catch {
    return false;
  }
}

export const LIFE_HORIZON_STORAGE_VERSION = STORAGE_VERSION;
export const LIFE_HORIZON_SLOTS = Object.freeze(SLOT_KEYS.slice());

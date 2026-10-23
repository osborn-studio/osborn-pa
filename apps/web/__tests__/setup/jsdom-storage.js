// Node >= 25 ships a built-in `localStorage` accessor on globalThis. Without --localstorage-file it
// returns undefined, and vitest's jsdom environment does not override a global that already exists, so
// jsdom test files see `localStorage === undefined` (CI runs Node 22, which has no such global).
// When a jsdom document is present but localStorage is unusable, re-expose jsdom's own Storage.
// A no-op wherever localStorage already works (Node 22, node-environment test files).
if (typeof document !== 'undefined' && typeof globalThis.localStorage?.getItem !== 'function') {
  const storage = globalThis.jsdom?.window?.localStorage;
  if (storage && typeof storage.getItem === 'function') {
    Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true, enumerable: false });
  }
}

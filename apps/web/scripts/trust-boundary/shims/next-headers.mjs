// Stand-in for next/headers outside a Next request scope: an empty, read-only cookie jar.
const jar = { getAll: () => [], get: () => undefined, set() {}, delete() {}, has: () => false };
export async function cookies() { return jar; }
export async function headers() { return new Headers(); }
export async function draftMode() { return { isEnabled: false }; }

// Process-local only: never shared between deployments. Auth and workspace
// membership must be checked before constructing a key or reading this cache.
export function createReadCache({ ttlMs = 30000, maxEntries = 256, now = Date.now } = {}) {
  const entries = new Map();
  return {
    async get(key, load) {
      const existing = entries.get(key);
      if (existing && (existing.pending || existing.expires > now())) return existing.promise;
      entries.delete(key);
      if (entries.size >= maxEntries) {
        const evict = [...entries].find(([, value]) => !value.pending);
        if (!evict) throw Error('READ_CACHE_BUSY');
        entries.delete(evict[0]);
      }
      const entry = { pending: true, expires: 0 };
      entry.promise = Promise.resolve().then(load).then(value => {
        entry.pending = false; entry.expires = now() + ttlMs;
        return value;
      }, error => {
        if (entries.get(key) === entry) entries.delete(key);
        throw error;
      });
      entries.set(key, entry);
      return entry.promise;
    },
  };
}

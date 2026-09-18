// One verified capability's data, never a global account cache. The lifecycle
// alone can hand a copy to a freshly verified epoch in this boundary lifetime.
export function createAppStateDraftMemory(isCurrent, initial = []) {
  const rows = new Map(structuredClone(initial));
  const listeners = new Set();
  let version = 0;
  const notify = () => { version++; listeners.forEach(fn => fn()); };
  return {
    get: key => isCurrent() ? structuredClone(rows.get(key)) : undefined,
    entries: () => isCurrent() ? structuredClone([...rows]) : [],
    getVersion: () => version,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    set(key, value) { if (isCurrent()) { rows.set(key, structuredClone(value)); notify(); } },
    clear(key) { if (isCurrent() && rows.delete(key)) notify(); },
    exportData: () => structuredClone([...rows]),
    dispose() { rows.clear(); listeners.clear(); },
  };
}
export const draftObservation = state => structuredClone({
  value: state.value, ready: state.ready, generation: state.generation,
  cloud: state.cloud ? { state_revision: state.cloud.state_revision } : null,
});

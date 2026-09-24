'use client';
import { useCallback, useEffect, useState } from 'react';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// A URL selection is independent of list pagination. Wait for hydration before
// writing the URL so the initial null state cannot erase a shared article link.
export function useReaderSelection() {
  const [selection, setSelection] = useState({ id: null, ready: false, patch: {} });
  useEffect(() => {
    const open = new URLSearchParams(window.location.search).get('open');
    setSelection({ id: open && UUID.test(open) ? open.toLowerCase() : null, ready: true, patch: {} });
  }, []);
  useEffect(() => {
    if (!selection.ready) return;
    const url = new URL(window.location.href);
    if (selection.id) url.searchParams.set('open', selection.id);
    else url.searchParams.delete('open');
    window.history.replaceState(window.history.state, '', url);
  }, [selection.id, selection.ready]);
  const setSelectedId = useCallback(id => setSelection({ id, ready: true, patch: {} }), []);
  const patchSelected = useCallback((id, patch) => {
    setSelection(previous => previous.id === id
      ? { ...previous, patch: { ...previous.patch, ...patch } } : previous);
  }, []);
  return { selectedId: selection.id, setSelectedId, selectedPatch: selection.patch, patchSelected };
}

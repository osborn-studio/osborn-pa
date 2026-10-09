'use client';
// useLocalScope — React view of the browser storage scope (lib/local/scope.js).
// `ready` turns true once the session user is resolved (or known to be absent);
// components that read per-user local storage synchronously wait for it so the
// first read never happens under an unknown (or stale) account.
import { useEffect, useState } from 'react';
import { getScope, onScopeChange } from '../lib/local/scope.js';
import { ensureScope } from '../lib/local/session-scope.js';

export function useLocalScope() {
  const [state, setState] = useState(() => ({ ...getScope(), ready: false }));
  useEffect(() => {
    let disposed = false;
    const unsubscribe = onScopeChange((scope) => { if (!disposed) setState({ ...scope, ready: true }); });
    ensureScope().then((scope) => { if (!disposed) setState({ ...scope, ready: true }); });
    return () => { disposed = true; unsubscribe(); };
  }, []);
  return state;
}

export default useLocalScope;

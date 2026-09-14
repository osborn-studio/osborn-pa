'use client';

import { createContext, useContext } from 'react';

const ShellContext = createContext(false);

export function ShellProvider({ enabled = false, children }) {
  return <ShellContext.Provider value={enabled === true}>{children}</ShellContext.Provider>;
}

export function useShellEnabled() {
  return useContext(ShellContext);
}

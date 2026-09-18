'use client';

import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';
import { createAppStateAccountLifecycle } from '../lib/app-state-account-lifecycle.js';

const AccountContext = createContext(null);
export const useAppStateAccount = () => useContext(AccountContext);

// Capture this epoch's capability, never a mutable ref to a newer account.
// Also fence queued functional updaters and callbacks retained after unmount.
export function useAccountState(initial) {
  const account = useAppStateAccount();
  const [value, setValue] = useState(initial);
  const mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const set = useCallback(next => {
    if (!account) { setValue(next); return; }
    if (!mounted.current || !account.isCurrent()) return;
    setValue(previous => mounted.current && account.isCurrent()
      ? (typeof next === 'function' ? next(previous) : next) : previous);
  }, [account]);
  return [value, set];
}

export default function AppStateAccountBoundary({ children, durable = process.env.NEXT_PUBLIC_APP_STATE_DURABLE === 'on' }) {
  const existing = useAppStateAccount();
  return existing ? children : <OwnedBoundary durable={durable}>{children}</OwnedBoundary>;
}

function OwnedBoundary({ children, durable }) {
  const [state, setState] = useState({ status: 'verifying', capability: null });
  const controller = useRef(null);
  const privateDOM = useRef(null);
  useLayoutEffect(() => {
    // Layout cleanup revokes before business child cleanup can dispatch.
    // Construct per effect, so StrictMode cleanup never resurrects a disposed
    // controller/capability. No business child exists until getUser succeeds.
    const lifecycle = createAppStateAccountLifecycle({ durable, onRevoke: () => {
      // Synchronous DOM fence, before React commits removal (including BFcache).
      if (privateDOM.current) { privateDOM.current.hidden = true; privateDOM.current.inert = true;
        privateDOM.current.querySelectorAll('dialog').forEach(dialog => { dialog.close?.(); dialog.hidden = true; }); }
    } });
    controller.current = lifecycle;
    const unsubscribe = lifecycle.subscribe(() => setState(lifecycle.getSnapshot()));
    lifecycle.start();
    return () => { lifecycle.dispose(); unsubscribe(); controller.current = null; };
  }, [durable]);
  const account = state.capability;
  if (state.status === 'verified' && account?.isCurrent()) {
    return <AccountContext.Provider key={account.epoch} value={account}>
      {state.storageFailed && <p role="alert">本机缓存不可用；未同步修改可能在关闭或切换账号后丢失。</p>}
      {durable ? <div ref={privateDOM} data-app-state-private>{children}</div> : children}
    </AccountContext.Provider>;
  }
  const error = state.status === 'error';
  return <section aria-label="账号验证">
    <p role={error ? 'alert' : 'status'} aria-live="polite">
      {error ? '无法验证登录身份，请重试。' : state.status === 'signed-out' ? '请先登录后使用此视图。' : '正在验证登录身份…'}
    </p>
    {(error || state.status === 'signed-out') && <button type="button" onClick={() => controller.current?.retry()}>重试身份验证</button>}
  </section>;
}

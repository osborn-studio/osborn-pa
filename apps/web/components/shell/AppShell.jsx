'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams, useRouter } from 'next/navigation';
import { NAVIGATION_GROUPS, SHELL_CAPABILITIES, resolveNavigation } from '../../lib/shell/routes';
import { getBrowserSupabase } from '../../lib/supabase/client';
import ResizableShell from './ResizableShell';
import { ShellProvider } from './ShellContext';
import './app-shell.css';

const AUTH_PATHS = ['/auth', '/login', '/register', '/reset'];
const pa = SHELL_CAPABILITIES.find(capability => capability.id === 'pa');
const navigationLabel = item => item.id === 'portal' ? '文档门户' : item.label;

function NavigationLink({ item, active, onClick, selected, label = navigationLabel(item) }) {
  return <Link href={item.href} aria-label={label === navigationLabel(item) ? label : `${label}：${navigationLabel(item)}`} title={navigationLabel(item)}
    className="pa-shell-link" data-leaf={item.id} data-active={selected}
    aria-current={active?.leafId === item.id ? 'page' : undefined} onClick={onClick}>{label}</Link>;
}

function MoreDialog({ dialogRef, onClose, groups, active }) {
  function keyDown(event) {
    if (event.key === 'Escape') { event.preventDefault(); onClose(); return; }
    if (event.key !== 'Tab') return;
    const controls = [...event.currentTarget.querySelectorAll('a, button')].filter(control => !control.disabled);
    const first = controls[0], last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }
  return <dialog ref={dialogRef} id="pa-shell-more" className="pa-shell-more" aria-labelledby="pa-shell-more-title" aria-modal="true"
    onCancel={event => { event.preventDefault(); onClose(); }} onClose={onClose}
    onKeyDown={keyDown} onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="pa-shell-more-panel">
      <header><h2 id="pa-shell-more-title">更多模块</h2><button type="button" onClick={onClose}>关闭</button></header>
      <nav aria-label="更多模块">
        {groups.map(group => <section key={group.id}>
          <h3>{group.label}</h3>
          {group.items.map(item => <NavigationLink key={item.id} item={item} active={active} onClick={onClose} />)}
        </section>)}
      </nav>
    </div>
  </dialog>;
}

export default function AppShell({ enabled = false, capabilities, children, controls }) {
  const pathname = usePathname() || '/';
  const search = useSearchParams();
  const router = useRouter();
  const query = search?.toString() || '';
  const outsideShell = AUTH_PATHS.some(path => pathname === path || pathname.startsWith(`${path}/`));
  const approved = enabled === true && !outsideShell;
  const [invalidated, setInvalidated] = useState(false);
  const [listenerUnavailable, setListenerUnavailable] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const dialogRef = useRef(null);
  const triggerRef = useRef(null);
  const rootRef = useRef(null);
  const active = resolveNavigation(`${pathname}${query ? `?${query}` : ''}`);
  const groups = NAVIGATION_GROUPS.map(group => ({ ...group,
    items: group.items.filter(item => !item.requiresCapability || capabilities?.[item.requiresCapability] === true),
  }));

  // Identity is used only to invalidate a stale server decision, never to grant one.
  // A full document refresh also discards the previous account's business state.
  useEffect(() => {
    if (!approved) return;
    let subscription;
    let identity;
    const invalidate = () => { setInvalidated(true); window.location.reload(); };
    try {
      ({ data: { subscription } } = getBrowserSupabase().auth.onAuthStateChange((event, session) => {
        const nextIdentity = session?.user?.id;
        if (event === 'INITIAL_SESSION') {
          identity = nextIdentity;
          if (!identity) invalidate();
        } else if (event === 'SIGNED_OUT' || (event === 'SIGNED_IN' && !identity)
          || (identity && nextIdentity !== identity)) {
          invalidate();
        } else if (event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') {
          router.refresh();
        }
      }));
    } catch { setListenerUnavailable(true); }
    const revalidate = () => { if (document.visibilityState === 'visible') router.refresh(); };
    const restore = event => { if (event.persisted) invalidate(); };
    window.addEventListener('pageshow', restore);
    document.addEventListener('visibilitychange', revalidate);
    return () => {
      subscription?.unsubscribe();
      window.removeEventListener('pageshow', restore);
      document.removeEventListener('visibilitychange', revalidate);
    };
  }, [approved, router]);

  useEffect(() => { setMoreOpen(false); }, [pathname, query, approved]);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (moreOpen) {
      dialog.showModal(); // Native top layer makes ALL background controls inert, including portals.
      dialog.querySelector('button')?.focus();
    } else if (dialog.open) {
      dialog.close();
      const trigger = triggerRef.current;
      if (trigger?.isConnected && !trigger.closest('[hidden]')) trigger.focus();
      else rootRef.current?.querySelector('.r05-shell-main')?.focus();
    }
  }, [moreOpen]);

  if (!approved || listenerUnavailable) return <ShellProvider enabled={false}>{children}{controls}</ShellProvider>;
  if (invalidated) return <p role="status">正在重新验证登录状态…</p>;

  return <ShellProvider enabled>
    <div ref={rootRef} className="pa-app-shell">
      <ResizableShell sidebar={({ collapsed }) => <nav className="pa-shell-desktop" aria-label="主导航">
        {groups.map(group => <section key={group.id} data-active={active?.groupId === group.id}>
          <h2>{group.label}</h2>
          {group.items.map(item => <NavigationLink key={item.id} item={item} active={active}
            label={collapsed ? navigationLabel(item).slice(0, 2) : navigationLabel(item)} />)}
        </section>)}
      </nav>}
        mobileNavigation={<nav className="pa-shell-mobile" aria-label="主导航">
          {groups.slice(0, 3).map(group => <NavigationLink key={group.id} item={group.items[0]}
            active={active} selected={active?.groupId === group.id} label={group.label} />)}
          <button type="button" disabled aria-label={pa.ariaLabel} title={pa.ariaLabel}>{pa.label}<small>未开放</small></button>
          <button type="button" aria-haspopup="dialog" aria-controls="pa-shell-more"
            aria-expanded={moreOpen} data-active={active?.groupId === 'more'}
            onClick={event => { triggerRef.current = event.currentTarget; setMoreOpen(true); }}>更多</button>
        </nav>}>
        <div className="pa-shell-page" data-page={pathname}>{children}</div>
        {controls && <div className="pa-shell-controls" aria-label="全局工具">{controls}</div>}
        <MoreDialog dialogRef={dialogRef} groups={groups} active={active} onClose={() => setMoreOpen(false)} />
      </ResizableShell>
    </div>
  </ShellProvider>;
}

'use client';

import { useLayoutEffect, useId, useRef, useState } from 'react';
import {
  DEFAULT_PREFERENCE, PREFERENCE_KEY, parsePreference, layoutForWidth,
  dragPreference, keyboardPreference,
} from './sidebar-layout.js';
import './shell.css';

/**
 * Opt-in shell; deliberately not imported by a production layout.
 * sidebar: React node, or ({ collapsed, width }) => React node for icon labels.
 * mobileNavigation: supplied navigation node (the shell invents no destinations).
 * children: stays in the same main element across every resize and breakpoint.
 * The parent supplies the available width/height; overflowing main content scrolls locally.
 */
export default function ResizableShell({ sidebar, mobileNavigation, children }) {
  const rootRef = useRef(null);
  const mainRef = useRef(null);
  const toggleRef = useRef(null);
  const separatorRef = useRef(null);
  const mobileNavigationRef = useRef(null);
  const sidebarId = useId();
  const [containerWidth, setContainerWidth] = useState(null);
  const widthRef = useRef(null);
  const [transitionsReady, setTransitionsReady] = useState(false);
  const [preference, setPreference] = useState(DEFAULT_PREFERENCE);
  const preferenceRef = useRef(DEFAULT_PREFERENCE);
  const dragRef = useRef(null);
  const [dragging, setDragging] = useState(false);
  const measured = containerWidth !== null;
  const layout = measured ? layoutForWidth(containerWidth, preference)
    : { mode: 'unmeasured', width: 0, max: 56, resizable: false };

  function updatePreference(next, persist = false) {
    preferenceRef.current = next;
    setPreference(next);
    if (persist) {
      try { window.localStorage.setItem(PREFERENCE_KEY, JSON.stringify(next)); } catch {
        // Storage is optional: resizing continues in memory.
      }
    }
  }

  function finishDrag(commit, render = true) {
    const drag = dragRef.current;
    if (!drag) return;
    // Clear first: releasing capture can dispatch lostpointercapture synchronously.
    dragRef.current = null;
    if (render) {
      setDragging(false);
      const changed = commit && preferenceRef.current !== drag.preference;
      updatePreference(changed ? preferenceRef.current : drag.preference, changed);
    }
    try {
      if (drag.element.hasPointerCapture(drag.pointerId)) drag.element.releasePointerCapture(drag.pointerId);
    } catch { /* Capture may already have been revoked by the browser. */ }
  }

  useLayoutEffect(() => {
    let active = true;
    try { updatePreference(parsePreference(window.localStorage.getItem(PREFERENCE_KEY))); } catch {
      // Includes browsers throwing on access to the localStorage property itself.
    }
    const measure = width => {
      if (!active) return;
      if (width !== widthRef.current) {
        // Move focus before React disables/hides the control (native blur can lose it).
        const focused = document.activeElement;
        const nextLayout = layoutForWidth(width, preferenceRef.current);
        const hidesMobileFocus = nextLayout.mode !== 'mobile'
          && mobileNavigationRef.current?.contains(focused);
        if (hidesMobileFocus || (!nextLayout.resizable
          && (focused === separatorRef.current || focused === toggleRef.current))) {
          mainRef.current?.focus({ preventScroll: true });
        }
        // Also cancel cap changes within desktop, so no stale drag geometry is committed.
        finishDrag(false);
        widthRef.current = width;
        setContainerWidth(width);
      }
    };
    // Synchronous content-box measurement, matching ResizeObserver, including fractions.
    // Computed width avoids viewport assumptions and transformed bounding-box dimensions.
    const style = getComputedStyle(rootRef.current);
    const inset = style.boxSizing === 'border-box'
      ? parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
        + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth) : 0;
    measure(Math.max(0, parseFloat(style.width) - inset));
    const observer = new ResizeObserver(entries => measure(entries[0].contentRect.width));
    observer.observe(rootRef.current);
    const cancel = () => finishDrag(false);
    const escape = event => {
      if (event.key === 'Escape' && dragRef.current) {
        event.preventDefault();
        cancel();
      }
    };
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', escape);
    return () => {
      active = false;
      observer.disconnect();
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', escape);
      finishDrag(false, false);
    };
  }, []);

  useLayoutEffect(() => {
    if (!measured) return;
    let active = true;
    // Two frames leave a paint opportunity with measured geometry and transitions off.
    // Each effect setup owns its frame; StrictMode cleanup cancels either pending frame.
    let frame = requestAnimationFrame(() => {
      if (!active) return;
      frame = requestAnimationFrame(() => {
        if (active) setTransitionsReady(true);
      });
    });
    return () => { active = false; cancelAnimationFrame(frame); };
  }, [measured]);

  function command(key) {
    if (dragRef.current) return;
    const next = keyboardPreference(key, widthRef.current, preferenceRef.current);
    if (next && next !== preferenceRef.current) updatePreference(next, true);
  }

  function pointerDown(event) {
    if (dragRef.current || !event.isPrimary || event.button !== 0) return;
    const current = layoutForWidth(widthRef.current, preferenceRef.current);
    if (!current.resizable) return;
    const element = event.currentTarget;
    try { element.setPointerCapture(event.pointerId); } catch { return; }
    event.preventDefault();
    element.focus({ preventScroll: true });
    dragRef.current = {
      pointerId: event.pointerId, element, x: event.clientX, width: current.width,
      containerWidth: widthRef.current, preference: preferenceRef.current,
    };
    setDragging(true);
  }

  function pointerMove(event) {
    const drag = dragRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    const delta = event.clientX - drag.x;
    // A click (or returning exactly to the start) must not replace a capped preference.
    updatePreference(delta === 0 ? drag.preference
      : dragPreference(drag.width + delta, drag.containerWidth, drag.preference));
  }

  return (
    <div ref={rootRef} className="r05-shell" data-mode={layout.mode}
      data-transitions-ready={transitionsReady}
      data-dragging={dragging} style={{ '--shell-sidebar-width': `${layout.width}px` }}>
      <aside id={sidebarId} className="r05-shell-sidebar" hidden={!measured || layout.mode === 'mobile'}>
        <button ref={toggleRef} type="button" className="r05-shell-toggle"
          aria-label={layout.mode === 'expanded' ? 'Collapse sidebar' : 'Expand sidebar'}
          aria-controls={sidebarId} aria-expanded={layout.mode === 'expanded'}
          disabled={!layout.resizable} onClick={() => command('Enter')}>
          <span aria-hidden="true">{layout.mode === 'expanded' ? '«' : '»'}</span>
        </button>
        {typeof sidebar === 'function'
          ? sidebar({ collapsed: layout.mode !== 'expanded', width: layout.width }) : sidebar}
      </aside>
      <div ref={separatorRef} className="r05-shell-separator" hidden={!measured || layout.mode === 'mobile'}
        role="separator" aria-label="Sidebar width" aria-orientation="vertical"
        aria-controls={sidebarId} aria-valuemin={56} aria-valuemax={layout.max}
        aria-valuenow={layout.width} aria-valuetext={layout.mode === 'expanded'
          ? `${Math.round(layout.width)} pixels` : 'Collapsed, 56 pixels'}
        aria-disabled={!layout.resizable} tabIndex={layout.resizable ? 0 : -1}
        onKeyDown={event => {
          if (keyboardPreference(event.key, widthRef.current, preferenceRef.current)) {
            event.preventDefault();
            command(event.key);
          }
        }}
        onDoubleClick={() => command('Reset')}
        onPointerDown={pointerDown} onPointerMove={pointerMove}
        onPointerUp={event => {
          if (dragRef.current?.pointerId === event.pointerId) {
            pointerMove(event);
            finishDrag(true);
          }
        }}
        onPointerCancel={event => {
          if (dragRef.current?.pointerId === event.pointerId) finishDrag(false);
        }}
        onLostPointerCapture={event => {
          if (dragRef.current?.pointerId === event.pointerId) finishDrag(false);
        }} />
      <main ref={mainRef} className="r05-shell-main" tabIndex={-1}>{children}</main>
      <div ref={mobileNavigationRef} className="r05-shell-mobileNavigation" hidden={layout.mode !== 'mobile'}>
        {mobileNavigation}
      </div>
    </div>
  );
}

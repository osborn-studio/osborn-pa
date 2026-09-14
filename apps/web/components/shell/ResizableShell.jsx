'use client';

import { useEffect, useId, useRef, useState } from 'react';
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
  const sidebarId = useId();
  const [containerWidth, setContainerWidth] = useState(0);
  const widthRef = useRef(0);
  const [preference, setPreference] = useState(DEFAULT_PREFERENCE);
  const preferenceRef = useRef(DEFAULT_PREFERENCE);
  const dragRef = useRef(null);
  const [dragging, setDragging] = useState(false);
  const layout = layoutForWidth(containerWidth, preference);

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

  useEffect(() => {
    try { updatePreference(parsePreference(window.localStorage.getItem(PREFERENCE_KEY))); } catch {
      // Includes browsers throwing on access to the localStorage property itself.
    }
    const observer = new ResizeObserver(entries => {
      const width = entries[0].contentRect.width;
      if (width !== widthRef.current) {
        // Also cancel cap changes within desktop, so no stale drag geometry is committed.
        finishDrag(false);
        widthRef.current = width;
        setContainerWidth(width);
      }
    });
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
      observer.disconnect();
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', escape);
      finishDrag(false, false);
    };
  }, []);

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
      data-dragging={dragging} style={{ '--shell-sidebar-width': `${layout.width}px` }}>
      <aside id={sidebarId} className="r05-shell-sidebar" hidden={layout.mode === 'mobile'}>
        <button type="button" className="r05-shell-toggle"
          aria-label={layout.mode === 'expanded' ? 'Collapse sidebar' : 'Expand sidebar'}
          aria-controls={sidebarId} aria-expanded={layout.mode === 'expanded'}
          disabled={!layout.resizable} onClick={() => command('Enter')}>
          <span aria-hidden="true">{layout.mode === 'expanded' ? '«' : '»'}</span>
        </button>
        {typeof sidebar === 'function'
          ? sidebar({ collapsed: layout.mode !== 'expanded', width: layout.width }) : sidebar}
      </aside>
      <div className="r05-shell-separator" hidden={layout.mode === 'mobile'}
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
      <main className="r05-shell-main">{children}</main>
      <div className="r05-shell-mobileNavigation" hidden={layout.mode !== 'mobile'}>
        {mobileNavigation}
      </div>
    </div>
  );
}

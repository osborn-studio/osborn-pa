'use client';
// components/schedule/EventActionMenu.jsx
// Shared overflow menu (the right-bottom "…" button on schedule cards in
// both WeekGridView grid view and DailyScheduleView strip view).
//
// Design: docs/osborn-pa-cloud/19_SCHEDULE_EVENT_MENU_DESIGN.md
// Pattern follows GoalBoard's CardMenuPortal (Bug #2 fix 2026-05-13):
//   - createPortal to document.body to escape the column's overflow-clip
//     and any sibling stacking context.
//   - position computed from anchor button's getBoundingClientRect();
//     flips upward when the menu would overflow the viewport bottom.
//   - closes on any ancestor scroll (capture-phase) and resize.
//   - the trigger button (not in this file) should carry
//     aria-haspopup="menu" + aria-expanded; this panel carries role="menu".

import { useEffect, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';

const MI_BASE = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  width: '100%',
  padding: '7px 11px',
  background: 'none',
  border: 'none',
  color: 'var(--text-muted)',
  fontSize: 12,
  cursor: 'pointer',
  textAlign: 'left',
  fontFamily: 'var(--font-body)',
  transition: 'all .1s',
};
const MI_DIV = { height: 1, background: 'var(--border)', margin: '3px 0' };

export default function EventActionMenu({
  open,
  anchorRef,
  onClose,
  onMarkDone,
  onAddGoal,
  onEdit,
  onDelete,
  eventDone,
}) {
  const [coords, setCoords] = useState(null);
  useLayoutEffect(() => {
    if (!open) return;
    const a = anchorRef?.current;
    if (!a) return;
    const r = a.getBoundingClientRect();
    const MENU_W = 165;
    const MENU_H = 240;
    const BUFFER = 4;
    const fitsBelow = r.bottom + MENU_H + BUFFER < window.innerHeight;
    setCoords({
      top: fitsBelow ? r.bottom + BUFFER : Math.max(8, r.top - MENU_H - BUFFER),
      // right-align the panel to the anchor so it visually drops from the trigger
      right: Math.max(8, window.innerWidth - r.right),
      width: MENU_W,
    });
  }, [open, anchorRef]);
  useEffect(() => {
    if (!open) return;
    const close = () => onClose && onClose();
    window.addEventListener('scroll', close, { capture: true, passive: true });
    window.addEventListener('resize', close, { passive: true });
    return () => {
      window.removeEventListener('scroll', close, { capture: true });
      window.removeEventListener('resize', close);
    };
  }, [open, onClose]);
  if (!open || !coords || typeof document === 'undefined') return null;
  const stop = (e) => e.stopPropagation();
  return createPortal(
    <div
      data-cm
      data-schedule-menu
      role="menu"
      onMouseDown={stop}
      onPointerDown={stop}
      onClick={stop}
      style={{
        position: 'fixed',
        top: coords.top,
        right: coords.right,
        width: coords.width,
        background: 'var(--bg-3)',
        border: '1px solid var(--border-glow)',
        borderRadius: 'var(--radius-md)',
        padding: '4px 0',
        zIndex: 9999,
        boxShadow: '0 6px 20px rgba(0,0,0,.5), 0 0 1px rgba(78,205,196,0.15)',
        maxHeight: 240,
        overflowY: 'auto',
      }}
    >
      <button
        role="menuitem"
        style={{ ...MI_BASE, color: eventDone ? '#e8a93e' : '#5dafb8' }}
        onClick={() => { onMarkDone && onMarkDone(); onClose && onClose(); }}
      >
        {eventDone ? '↺ 取消完成' : '✓ 标记完成'}
      </button>
      <button
        role="menuitem"
        style={{ ...MI_BASE, color: '#5dafb8' }}
        onClick={() => { onAddGoal && onAddGoal(); onClose && onClose(); }}
      >
        🎯 添加关联目标
      </button>
      <div style={MI_DIV} />
      <button
        role="menuitem"
        style={{ ...MI_BASE }}
        onClick={() => { onEdit && onEdit(); onClose && onClose(); }}
      >
        ✎ 编辑
      </button>
      <button
        role="menuitem"
        style={{ ...MI_BASE, color: '#e85d5d' }}
        onClick={() => { onDelete && onDelete(); onClose && onClose(); }}
      >
        🗑 删除
      </button>
    </div>,
    document.body,
  );
}

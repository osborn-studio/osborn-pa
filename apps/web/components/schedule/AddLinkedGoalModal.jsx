'use client';
// components/schedule/AddLinkedGoalModal.jsx
// Bug fix 2026-05-13 — small modal that lets the user create a Goal Skill
// goal seeded from a schedule event. Design rationale §4.4 of
// docs/osborn-pa-cloud/19_SCHEDULE_EVENT_MENU_DESIGN.md.
//
// Save delivers { text, column } to the caller. The caller is responsible
// for POSTing /api/notion-goals with source="schedule_link" and writing
// the back-reference into the event's `notes` field. Keeping this modal
// presentational means the same component can be re-used from both
// schedule views without any plumbing differences.

import { useMemo, useState } from 'react';
import { COLS } from '../lib';

// Default goal column based on the event's date relative to today.
function defaultColumnFor(eventDate) {
  if (!eventDate) return 'today';
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const ev = new Date(`${eventDate}T00:00:00`);
    const diffDays = Math.round((ev.getTime() - today.getTime()) / 86400000);
    if (diffDays <= 0) return 'today';
    if (diffDays === 1) return 'tomorrow';
    if (diffDays <= 6) return 'this_week';
    if (diffDays <= 30) return 'this_month';
    if (diffDays <= 90) return 'this_year';
    return 'lifetime';
  } catch { return 'today'; }
}

export default function AddLinkedGoalModal({ event, onSave, onClose }) {
  const initialColumn = useMemo(() => defaultColumnFor(event?.date), [event]);
  const [text, setText] = useState(event?.title || '');
  const [column, setColumn] = useState(initialColumn);
  const canSave = text.trim().length > 0;
  const dateLabel = event?.timeStart
    ? `${event.date} ${event.timeStart}`
    : event?.date || '';
  const save = () => {
    if (!canSave) return;
    onSave({ text: text.trim(), column });
  };
  return (
    <div
      style={{
        position: 'fixed', inset: 0,
        background: 'rgba(0,0,0,.6)', backdropFilter: 'blur(4px)',
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        zIndex: 200,
      }}
      onClick={onClose}
    >
      <div
        style={{
          width: 'min(440px, 92vw)',
          background: '#1a2a3a',
          border: '1px solid rgba(255,255,255,.08)',
          borderRadius: 12,
          padding: '20px 18px 18px',
          boxShadow: '0 8px 30px rgba(0,0,0,.5)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <h3 style={{ fontSize: 15, fontWeight: 600, margin: '0 0 4px', color: '#e8e6e1' }}>
          🎯 为日程添加关联目标
        </h3>
        <p style={{ fontSize: 11, color: 'rgba(232,230,225,.45)', margin: '0 0 14px' }}>
          来自：{event?.title}{dateLabel && ` · ${dateLabel}`}
        </p>

        <div style={{ marginBottom: 14 }}>
          <div style={{ fontSize: 10, color: 'rgba(232,230,225,.4)', marginBottom: 6, fontFamily: 'var(--font-mono)', textTransform: 'uppercase', letterSpacing: '.5px' }}>
            目标内容
          </div>
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); save(); } }}
            placeholder="例如：与投资人晨会前确认本周关键议程…"
            autoFocus
            rows={2}
            style={{
              width: '100%', boxSizing: 'border-box',
              background: 'rgba(13,20,32,.6)',
              border: '1px solid rgba(93,175,184,.25)',
              borderRadius: 7, color: '#e8e6e1', fontSize: 12.5,
              padding: '8px 10px', outline: 'none', resize: 'vertical',
              fontFamily: 'inherit', lineHeight: 1.45,
            }}
          />
        </div>

        <div style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 10, color: 'rgba(232,230,225,.4)', marginBottom: 6, fontFamily: 'var(--font-mono)', textTransform: 'uppercase', letterSpacing: '.5px' }}>
            归类列
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {COLS.map((c) => (
              <button
                key={c.id}
                onClick={() => setColumn(c.id)}
                style={{
                  padding: '5px 11px', borderRadius: 6, fontSize: 11.5, cursor: 'pointer',
                  border: `1px solid ${column === c.id ? c.color : 'rgba(255,255,255,.08)'}`,
                  background: column === c.id ? `${c.color}22` : 'transparent',
                  color: column === c.id ? c.color : 'rgba(232,230,225,.55)',
                  display: 'flex', alignItems: 'center', gap: 5,
                }}
              >
                <span style={{ width: 5, height: 5, borderRadius: 3, background: c.color }} />
                {c.label}
              </button>
            ))}
          </div>
        </div>

        <div style={{ display: 'flex', gap: 8 }}>
          <button
            onClick={onClose}
            style={{
              flex: 1, padding: 9, borderRadius: 7,
              background: 'rgba(255,255,255,.04)', border: '1px solid rgba(255,255,255,.08)',
              color: 'rgba(232,230,225,.6)', fontSize: 12.5, cursor: 'pointer',
            }}
          >
            取消
          </button>
          <button
            onClick={save}
            disabled={!canSave}
            style={{
              flex: 2, padding: 9, borderRadius: 7, border: 'none',
              background: canSave ? '#5dafb8' : 'rgba(93,175,184,.3)',
              color: canSave ? '#0a1a24' : 'rgba(255,255,255,.5)',
              fontSize: 13, fontWeight: 600,
              cursor: canSave ? 'pointer' : 'not-allowed',
            }}
          >
            创建目标
          </button>
        </div>
      </div>
    </div>
  );
}

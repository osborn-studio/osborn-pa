'use client';
// SyncStatus.jsx — global floating sync indicator (bottom-left).
// Phase A: shows last successful sync timestamp from sync_state.
// Phase B: shows pending outbox count when > 0; clicking opens a dead-letter
//          inspector listing failed mutations with retry/discard actions.
//
// States (priority order):
//   1. dead-letter > 0  → red badge "N 条同步失败 · 点击查看"
//   2. !navigator.onLine → red dot "离线模式"
//   3. pending > 0       → amber dot "待同步 N 条"
//   4. last_pulled_at    → cyan dot "上次同步 xx 秒前"
//   5. cold cache        → amber dot "尚未同步"

import { useEffect, useState, useCallback } from 'react';
import { readSyncState } from '../lib/local/db';
import outbox from '../lib/local/outbox';

const ENTITIES = ['knowledge', 'goals', 'schedule'];
const POLL_MS = 5000;

function formatRelative(iso) {
  if (!iso) return null;
  const ms = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(ms)) return null;
  if (ms < 0) return '刚刚';
  if (ms < 10_000) return '刚刚';
  if (ms < 60_000) return `${Math.round(ms / 1000)} 秒前`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} 分钟前`;
  if (ms < 86_400_000) return `${Math.round(ms / 3_600_000)} 小时前`;
  return `${Math.round(ms / 86_400_000)} 天前`;
}

function shortRequestSummary(req) {
  if (!req) return '';
  const { method, url } = req;
  const trimmed = (url || '').replace(/^https?:\/\/[^/]+/, '').slice(0, 64);
  return `${method || 'GET'} ${trimmed}`;
}

export default function SyncStatus() {
  const [online, setOnline] = useState(true);
  const [latest, setLatest] = useState(null);
  const [pending, setPending] = useState(0);
  const [dead, setDead] = useState([]);
  const [open, setOpen] = useState(false);
  const [, force] = useState(0);

  // online/offline
  useEffect(() => {
    if (typeof window === 'undefined') return;
    setOnline(navigator.onLine);
    const onUp = () => setOnline(true);
    const onDown = () => setOnline(false);
    window.addEventListener('online', onUp);
    window.addEventListener('offline', onDown);
    return () => {
      window.removeEventListener('online', onUp);
      window.removeEventListener('offline', onDown);
    };
  }, []);

  const refreshAll = useCallback(async () => {
    try {
      const states = await Promise.all(ENTITIES.map((e) => readSyncState(e)));
      const stamps = states.map((s) => s?.last_pulled_at).filter(Boolean).sort();
      setLatest(stamps.length ? stamps[stamps.length - 1] : null);
      setPending(await outbox.pendingCount());
      setDead(await outbox.listDead());
    } catch {
      // best-effort UI signal — never throw
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const wrapped = async () => { if (!cancelled) await refreshAll(); };
    wrapped();
    const id = setInterval(wrapped, POLL_MS);
    const tick = setInterval(() => force((n) => (n + 1) % 1_000_000), 1000);
    const unsub = outbox.subscribe(wrapped);
    return () => {
      cancelled = true;
      clearInterval(id);
      clearInterval(tick);
      unsub();
    };
  }, [refreshAll]);

  const deadCount = dead.length;
  let label;
  let dot;
  if (deadCount > 0) {
    label = `${deadCount} 条同步失败 · 点击查看`;
    dot = '#e85d5d';
  } else if (!online) {
    label = pending > 0 ? `离线模式 · 待同步 ${pending} 条` : '离线模式';
    dot = '#e85d5d';
  } else if (pending > 0) {
    label = `待同步 ${pending} 条`;
    dot = '#d4a96a';
  } else if (latest) {
    label = `上次同步 ${formatRelative(latest)}`;
    dot = '#5dafb8';
  } else {
    label = '尚未同步';
    dot = '#d4a96a';
  }

  const interactive = deadCount > 0;

  return (
    <>
      <button
        type="button"
        role="status"
        aria-live="polite"
        aria-haspopup={interactive ? 'dialog' : undefined}
        onClick={interactive ? () => setOpen(true) : undefined}
        title={
          deadCount > 0
            ? '点击查看失败队列，可重试或丢弃'
            : !online
              ? '当前离线，正在使用本地缓存'
              : latest
                ? `最近一次成功同步：${latest}`
                : '本地暂无缓存数据'
        }
        style={{
          position: 'fixed',
          left: 12,
          bottom: 12,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 6,
          padding: '6px 10px',
          borderRadius: 999,
          background: 'rgba(13, 20, 32, 0.78)',
          border: '1px solid rgba(255, 255, 255, 0.08)',
          color: 'rgba(232, 230, 225, 0.78)',
          fontSize: 11,
          fontFamily:
            'var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace)',
          boxShadow: '0 6px 18px rgba(0, 0, 0, 0.25)',
          zIndex: 50,
          pointerEvents: interactive ? 'auto' : 'none',
          cursor: interactive ? 'pointer' : 'default',
          userSelect: 'none',
        }}
      >
        <span
          aria-hidden="true"
          style={{
            width: 7,
            height: 7,
            borderRadius: '50%',
            background: dot,
            boxShadow: `0 0 6px ${dot}`,
          }}
        />
        <span>{label}</span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="失败队列"
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.55)',
            backdropFilter: 'blur(3px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 200,
          }}
          onClick={() => setOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '90%',
              maxWidth: 520,
              maxHeight: '70vh',
              overflowY: 'auto',
              background: '#1a2a3a',
              border: '1px solid rgba(255,255,255,0.08)',
              borderRadius: 12,
              padding: 16,
              color: '#e8e6e1',
              fontFamily: 'var(--font-body, sans-serif)',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
              <h3 style={{ margin: 0, fontSize: 14, fontWeight: 600, color: '#e85d5d' }}>
                失败队列（{deadCount}）
              </h3>
              <button
                type="button"
                onClick={() => setOpen(false)}
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: 'rgba(232,230,225,.5)',
                  cursor: 'pointer',
                  fontSize: 16,
                }}
              >
                ✕
              </button>
            </div>
            <p style={{ margin: '0 0 12px', fontSize: 11, color: 'rgba(232,230,225,.5)', lineHeight: 1.5 }}>
              这些操作尚未同步成功。已发送的阅读操作须先确认结果；同篇文章的后续操作会等待，避免旧状态覆盖新状态。
            </p>
            {dead.map((row) => (
              <div
                key={row.seq}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '8px 10px',
                  marginBottom: 6,
                  background: 'rgba(232,93,93,.08)',
                  border: '1px solid rgba(232,93,93,.18)',
                  borderRadius: 8,
                }}
              >
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 12, fontWeight: 500, color: '#e8e6e1' }}>
                    {row.entity} · {row.op}
                    {row.ref_id ? <span style={{ color: 'rgba(232,230,225,.4)' }}> · {row.ref_id}</span> : null}
                  </div>
                  <div style={{ fontSize: 10, color: 'rgba(232,230,225,.45)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {shortRequestSummary(row.request)}
                  </div>
                  {row.last_error && (
                    <div style={{ fontSize: 10, color: '#e85d5d', marginTop: 2 }}>
                      {row.last_error}
                    </div>
                  )}
                  {!outbox.canRetry(row) && (
                    <div style={{ fontSize: 10, color: '#e85d5d', marginTop: 2 }}>
                      已有更新的阅读操作；旧操作已被拒绝，不能重试，可丢弃。
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  disabled={!outbox.canRetry(row)}
                  title={!outbox.canRetry(row) ? '该操作无法重试，请检查冲突并刷新列表' : '重试这次操作'}
                  onClick={async () => { await outbox.retry(row.seq); await refreshAll(); }}
                  style={{
                    padding: '5px 10px',
                    borderRadius: 6,
                    border: '1px solid rgba(93,175,184,.4)',
                    background: 'rgba(93,175,184,.12)',
                    color: '#5dafb8',
                    fontSize: 11,
                    cursor: outbox.canRetry(row) ? 'pointer' : 'not-allowed',
                    opacity: outbox.canRetry(row) ? 1 : 0.5,
                  }}
                >
                  {row.retryable === false ? "需重新操作" : "重试"}
                </button>
                <button
                  type="button"
                  disabled={!outbox.canDiscard(row)}
                  title={!outbox.canDiscard(row) ? '请先重试确认这次操作的结果；确认前不能丢弃' : '丢弃未发送或已明确拒绝的操作'}
                  onClick={async () => { await outbox.discard(row.seq); await refreshAll(); }}
                  style={{
                    padding: '5px 10px',
                    borderRadius: 6,
                    border: '1px solid rgba(255,255,255,.08)',
                    background: 'transparent',
                    color: 'rgba(232,230,225,.55)',
                    fontSize: 11,
                    cursor: 'pointer',
                  }}
                >
                  {!outbox.canDiscard(row) ? '待确认' : row.dedupe_key?.startsWith('knowledge:event:') ? '丢弃该条目待同步操作' : '丢弃'}
                </button>
              </div>
            ))}
            {deadCount === 0 && (
              <p style={{ margin: '12px 0', fontSize: 12, color: 'rgba(232,230,225,.4)' }}>
                队列已清空。
              </p>
            )}
          </div>
        </div>
      )}
    </>
  );
}

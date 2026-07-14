'use client';
import { useState, useEffect, useRef } from 'react';
import { loadAllArticles } from '../../lib/knowledge-load-all';
import { I } from './icons';

// ── 全部载入 button (2026-05-16, design docs 28 + 30) ───────────────────────
// One click → IDB bulk-populates every cloud article. Idempotent: rows
// whose `_content` is already cached are skipped silently. Re-clicking
// after a partial run only fetches what's still missing.
//
// 2026-05-16 UX fixes (design doc 30):
//   - Done state holds 6 s with solid teal bg + white text + ✓ icon
//   - Button stays disabled during done so user has time to register it
//   - No post-success refetch (caused list "加载中…" flicker)
//   - Mobile: icon-only with 36×36 tap target, label moves to title
const DONE_FLASH_MS = 6000;

export default function LoadAllButton({ inboxToken, isMobile = false }) {
  const [state, setState] = useState({ phase: 'idle', label: '全部载入' });
  const [tip, setTip] = useState('把云端所有文章一次性缓存到本地浏览器');
  const flashTimer = useRef(null);

  useEffect(() => () => { if (flashTimer.current) clearTimeout(flashTimer.current); }, []);

  const flashDone = (label) => {
    setState({ phase: 'done', label });
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => {
      setState({ phase: 'idle', label: '全部载入' });
    }, DONE_FLASH_MS);
  };

  const click = async () => {
    // Hard gate: only idle or error can start. done locks the button
    // for DONE_FLASH_MS so the user actually sees the completion state.
    if (state.phase !== 'idle' && state.phase !== 'error') return;
    if (!inboxToken) {
      setState({ phase: 'error', label: '未登录' });
      setTip('缺少 INBOX_TOKEN，无法访问云端 API');
      return;
    }
    setState({ phase: 'enumerate', label: '枚举中…' });
    setTip('正在从云端获取文章清单');
    try {
      const result = await loadAllArticles({
        inboxToken,
        onProgress: (p) => {
          if (p.phase === 'enumerate') {
            const t = p.total ?? '?';
            setState({ phase: 'enumerate', label: `枚举 ${p.loaded} / ${t}` });
          } else if (p.phase === 'content') {
            setState({ phase: 'content', label: `载入 ${p.loaded} / ${p.total}` });
            setTip(`已跳过本地命中 ${p.cached} 篇 · 正在补全缺失`);
          }
        },
      });
      if (result.errors > 0) {
        setState({ phase: 'error', label: `部分失败 (${result.fetched}/${result.fetched + result.errors})` });
        setTip(result.lastError || '部分文章载入失败，请重试');
      } else if (result.fetched === 0) {
        flashDone('✓ 本地已最新');
        setTip(`所有 ${result.total} 篇文章已在本地缓存中`);
      } else {
        flashDone(`✓ 已载入 ${result.fetched} 篇`);
        setTip(`本次新增缓存 ${result.fetched} 篇，跳过 ${result.cached} 篇`);
      }
      // Note: no onComplete refetch. The visible list is metadata-only
      // and didn't change; load-all wrote content bodies straight into
      // IDB, so the next click on any row reads the cached body. The
      // previous fetchArticles() call here caused a visible "加载中…"
      // flicker (design doc 30 §2).
    } catch (err) {
      setState({ phase: 'error', label: '载入失败 (重试)' });
      setTip(err?.message || '网络错误，请稍后重试');
    }
  };

  const busy = state.phase === 'enumerate' || state.phase === 'content';
  const done = state.phase === 'done';
  const err  = state.phase === 'error';

  // ── Mobile icon-only variant — 36×36 tap target, no text ────────────────
  if (isMobile) {
    return (
      <button
        type="button"
        onClick={click}
        disabled={busy || done}
        aria-label="全部载入"
        aria-live="polite"
        title={`${state.label} — ${tip}`}
        style={{
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          width: 36, height: 36, minWidth: 36,
          padding: 0,
          background: done ? '#5dafb8'
                    : busy ? 'rgba(93,175,184,0.10)'
                    : err  ? 'rgba(232,93,93,0.10)'
                    : 'rgba(255,255,255,0.04)',
          border: `1px solid ${done ? '#5dafb8'
                                : busy ? 'rgba(93,175,184,0.25)'
                                : err  ? 'rgba(232,93,93,0.25)'
                                : 'rgba(255,255,255,0.08)'}`,
          borderRadius: 8,
          color: done ? '#fff'
               : err  ? '#e85d5d'
               : 'rgba(232,230,225,0.7)',
          cursor: busy || done ? 'default' : 'pointer',
          fontFamily: 'var(--font-body)',
          transition: 'all .15s',
        }}
      >
        {done ? <span style={{ fontSize: 16, fontWeight: 700, lineHeight: 1 }}>✓</span> : <I.Download />}
      </button>
    );
  }

  // ── Desktop variant — icon + text label ─────────────────────────────────
  return (
    <button
      type="button"
      onClick={click}
      disabled={busy || done}
      aria-label="全部载入"
      aria-live="polite"
      title={tip}
      style={{
        display: 'inline-flex', alignItems: 'center', gap: 5,
        padding: '4px 9px',
        fontSize: 11,
        fontWeight: 600,
        background: done ? '#5dafb8'
                  : busy ? 'rgba(93,175,184,0.10)'
                  : err  ? 'rgba(232,93,93,0.10)'
                  : 'rgba(255,255,255,0.04)',
        border: `1px solid ${done ? '#5dafb8'
                              : busy ? 'rgba(93,175,184,0.25)'
                              : err  ? 'rgba(232,93,93,0.25)'
                              : 'rgba(255,255,255,0.08)'}`,
        borderRadius: 6,
        color: done ? '#fff'
             : err  ? '#e85d5d'
             : 'rgba(232,230,225,0.7)',
        cursor: busy || done ? 'default' : 'pointer',
        fontFamily: 'var(--font-body)',
        transition: 'all .15s',
      }}
    >
      <I.Download />
      <span>{state.label}</span>
    </button>
  );
}

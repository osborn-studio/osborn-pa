'use client';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
const empty = { artifact: null, busy: false, message: '', enabled: false };
const messages = {
  DIGEST_DISABLED: '摘要生成尚未启用', DIGEST_BUSY: '摘要处理中或等待重试冷却，请在 90 秒后重新加载',
  DIGEST_SOURCE_TOO_LARGE: '正文超过摘要处理上限', DIGEST_NO_BODY: '没有可用的原文正文',
  DIGEST_SOURCE_CONFLICT: '正文版本已变化，请重新加载文章',
  CANONICAL_IMPORT_REQUIRED: '文章尚未就绪，摘要不可用',
};
// Memory only: never write artifacts into IndexedDB, article content or browser caches.
// Each committed account/article/revision session fences all outstanding responses.
export function useDigestReader(id, headers, source, body, accountKey) {
  const key = JSON.stringify([id, headers, accountKey, source?.item_id, source?.revision_id, source?.body_hash, source?.capture_epoch, body]);
  const active = useRef(null);
  const [state, setState] = useState(empty);
  const run = useCallback(async (session, action) => {
    if (!session || !session.id || !session.accountKey || session.body === undefined || session.closed || session.busy) return;
    session.busy = true;
    const valid = () => active.current === session && !session.closed;
    setState({ ...empty, session, busy: true, enabled: session.enabled });
    try {
      const response = await fetch('/api/knowledge-digest-article', {
        method: 'POST', cache: 'no-store', headers: { ...session.headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: session.id, action, ...(action === 'generate' && (session.pins || session.source) ? { source_revision: Object.fromEntries(['item_id', 'revision_id', 'body_hash', 'capture_epoch'].map(k => [k, (session.pins || session.source)[k]])) } : {}) }), signal: session.abort.signal,
      });
      const data = await response.json();
      if (!valid()) return;
      if (!response.ok || !data.ok) throw new Error(data.error);
      const a = data.artifact;
      // Newly captured articles have no translation/import pin. Bind the digest
      // load to the displayed original bytes, then keep its canonical revision
      // for the explicit generation response as well.
      if (!session.source) {
        if (!data.source_revision || typeof session.body !== 'string') throw new Error('DIGEST_SOURCE_CONFLICT');
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(session.body));
        if (!valid()) return;
        const bodyHash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
        if (bodyHash !== data.source_revision.body_hash) throw new Error('DIGEST_SOURCE_CONFLICT');
      }
      const expected = session.source || (action === 'generate' ? session.pins : null);
      const actual = a || data.source_revision;
      if (expected && actual && ['item_id', 'revision_id', 'body_hash', 'capture_epoch'].some(k => expected[k] != null && actual[k] !== expected[k])) throw new Error('DIGEST_SOURCE_CONFLICT');
      session.pins = data.source_revision || session.source;
      session.enabled = data.generation_enabled ?? session.enabled;
      setState({ session, artifact: a, busy: false, enabled: session.enabled, message: a ? '' : '当前版本暂无摘要' });
    } catch (error) {
      if (valid()) setState({ ...empty, session, enabled: session.enabled, message: messages[error.message] || '摘要不可用，请重新加载重试' });
    } finally { session.busy = false; }
  }, []);
  useLayoutEffect(() => {
    const session = { key, id, headers, source, body, accountKey, enabled: false, closed: false, abort: new AbortController() };
    active.current = session;
    setState({ ...empty, session });
    if (id && body !== undefined) run(session, 'load');
    return () => { session.closed = true; session.abort.abort(); };
    // key contains the full committed identity, not mutable status metadata.
  }, [key, run]); // eslint-disable-line react-hooks/exhaustive-deps
  const visible = state.session?.key === key && state.session === active.current ? state : empty;
  return { ...visible, generate: () => run(active.current, 'generate'), reload: () => run(active.current, 'load') };
}

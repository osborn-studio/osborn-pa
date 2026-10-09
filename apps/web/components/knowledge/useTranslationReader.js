'use client';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { getScopeUserId } from '../../lib/local/scope.js';
import { ensureScope } from '../../lib/local/session-scope.js';
import { useLocalScope } from '../useLocalScope.js';

const empty = { original: null, translation: null, version: 'original', source: null, loadedArticle: null, loading: false, translating: false, translationStatus: null };
function matches(artifact, source) {
  return !!artifact && !!source && ['en', 'zh'].includes(source.target_language)
    && typeof source.recipe_version === 'string' && artifact.revision_id === source.revision_id && artifact.body_hash === source.body_hash
    && artifact.item_id === source.item_id && artifact.target_language === source.target_language && artifact.recipe_version === source.recipe_version;
}

// Committed session identities reject A -> B -> A races as well as simple A -> B.
// Original-only offline cache can never win over an authoritative response.
export function useTranslationReader(selectedId, headers, repo) {
  const headersRef = useRef(headers);
  useLayoutEffect(() => { headersRef.current = headers; });
  const active = useRef(null);
  const [state, setState] = useState(empty);
  // The content belongs to the account that requested it (I10): the session starts only once the
  // account is known (deep links open an article before the auth lookup settles) and restarts when
  // the account changes.
  const { userId: scopeUser } = useLocalScope();
  useLayoutEffect(() => {
    const session = { id: selectedId, cancelled: false, loaded: false, pending: null, translating: false, abort: new AbortController() };
    active.current = session;
    const requester = getScopeUserId();
    const valid = () => !session.cancelled && active.current === session && getScopeUserId() === requester;
    setState({ ...empty, session, loading: !!selectedId });
    if (!selectedId) return () => { session.cancelled = true; };
    if (!requester) {
      // Account not known yet: resolve it; the scopeUser dependency restarts this effect once it is.
      // Resolved without a session: nothing to load (the Reader needs one).
      ensureScope().then(scope => { if (!scope.userId && !session.cancelled && active.current === session) setState(s => ({ ...s, loading: false })); });
      return () => { session.cancelled = true; };
    }
    repo.getCachedArticleContent(selectedId).then(body => {
      if (valid() && !session.loaded && body) setState(s => ({ ...s, original: body }));
    }).catch(() => {});
    fetch(`/api/knowledge-content?id=${selectedId}`, { headers: headersRef.current, signal: session.abort.signal })
      .then(async response => {
        if (!response.ok) throw new Error('Content unavailable');
        return response.json();
      }).then(data => {
        if (!valid()) return;
        session.loaded = true;
        const original = data.content_status === 'canonical_unavailable' ? null
          : ['canonical','legacy_unverified'].includes(data.content_status) ? (typeof data.content === 'string' ? data.content : null)
          : data.content || data.summary || null;
        const source = data.source_revision || null;
        session.source = source;
        const completed = matches(session.pending?.artifact, source) ? session.pending.artifact : null;
        const translation = completed || (data.translations || []).find(a => matches(a, source)) || null;
        setState(s => ({ ...s, original, source, translation, loadedArticle: data, loading: false, version: completed ? 'translation' : 'original', translationStatus: session.pending && !completed ? 'stale' : data.translation_status }));
        if (original) repo.setArticleContent(selectedId, original, { userId: requester }).catch(() => {});
      }).catch(() => {
        if (valid()) { session.loaded = true; setState(s => ({ ...s, loading: false })); }
      });
    return () => { session.cancelled = true; session.abort.abort(); };
  }, [selectedId, repo, scopeUser]);

  const translateArticle = useCallback(async article => {
    const session = active.current;
    if (!session || session.cancelled || session.translating || article.id !== session.id) return;
    const valid = () => !session.cancelled && active.current === session;
    session.translating = true;
    setState(s => ({ ...s, translating: true }));
    try {
      const response = await fetch('/api/knowledge-translate', {
        method: 'POST', headers: headersRef.current, body: JSON.stringify({ id: article.id }), signal: session.abort.signal,
      });
      if (!valid()) return;
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(error.error || `HTTP ${response.status}`);
      }
      // Server emits only progress and one terminal result. Stream bytes are
      // decoded before line parsing, including the decoder's final flush.
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '', terminal = null;
      try {
        while (true) {
          const { value, done } = await reader.read();
          buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
          let newline;
          while ((newline = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
            if (line.startsWith('data: ')) {
              const event = JSON.parse(line.slice(6));
              if (event.ok || event.error) terminal = event;
            }
          }
          if (done) break;
        }
      } finally { reader.releaseLock(); }
      if (!valid()) return;
      if (terminal?.error) throw new Error(terminal.error);
      if (!terminal?.ok || !matches(terminal.artifact, terminal.source_revision)) throw new Error('TRANSLATION_INCOMPLETE');
      if (session.loaded && !matches(terminal.artifact, session.source)) {
        setState(s => ({ ...s, translationStatus: 'stale' }));
        return;
      }
      session.pending = terminal;
      setState(s => matches(terminal.artifact, s.source)
        ? { ...s, translation: terminal.artifact, version: 'translation', translationStatus: 'available' } : s);
    } catch (error) {
      if (valid()) alert(`翻译失败: ${error.message}`);
    } finally {
      session.translating = false;
      if (valid()) setState(s => ({ ...s, translating: false }));
    }
  }, []);
  const selectVersion = useCallback(version => setState(s => ({ ...s, version: version === 'translation' && s.translation ? 'translation' : 'original' })), []);
  const visible = state.session === active.current && state.session?.id === selectedId ? state : empty;
  return { ...visible, content: visible.version === 'translation' ? visible.translation?.bilingual_body : visible.original, translateArticle, selectVersion };
}

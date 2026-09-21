'use client';
import { useCallback, useEffect, useRef, useState } from 'react';

const empty = { original: null, translation: null, version: 'original', source: null, loadedArticle: null, loading: false, translating: false };
function matches(artifact, source) {
  return !!artifact && !!source && artifact.revision_id === source.revision_id && artifact.body_hash === source.body_hash
    && artifact.item_id === source.item_id && artifact.capture_epoch === source.capture_epoch;
}

// Selection generations reject A -> B -> A races as well as simple A -> B.
// Original-only offline cache can never win over an authoritative response.
export function useTranslationReader(selectedId, headers, repo) {
  const selection = useRef({ id: selectedId, generation: 0 });
  if (selection.current.id !== selectedId) selection.current = { id: selectedId, generation: selection.current.generation + 1 };
  const generation = selection.current.generation;
  const headersRef = useRef(headers); headersRef.current = headers;
  const active = useRef(null);
  const [state, setState] = useState(empty);
  useEffect(() => {
    const session = { generation, cancelled: false, loaded: false, pending: null, translating: false, abort: new AbortController() };
    active.current = session;
    const valid = () => !session.cancelled && selection.current.generation === generation;
    setState({ ...empty, generation, loading: !!selectedId });
    if (!selectedId) return () => { session.cancelled = true; };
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
        const original = data.content || data.summary || null;
        const source = data.source_revision || null;
        const completed = matches(session.pending?.artifact, source) ? session.pending.artifact : null;
        const translation = completed || (data.translations || []).find(a => matches(a, source)) || null;
        setState(s => ({ ...s, original, source, translation, loadedArticle: data, loading: false, version: completed ? 'translation' : 'original' }));
        if (original) repo.setArticleContent(selectedId, original).catch(() => {});
      }).catch(() => {
        if (valid()) { session.loaded = true; setState(s => ({ ...s, loading: false })); }
      });
    return () => { session.cancelled = true; session.abort.abort(); };
  }, [selectedId, generation, repo]);

  const translateArticle = useCallback(async article => {
    const session = active.current;
    if (!session || session.cancelled || session.translating || article.id !== selection.current.id) return;
    const valid = () => !session.cancelled && selection.current.generation === session.generation;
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
      session.pending = terminal;
      setState(s => matches(terminal.artifact, s.source)
        ? { ...s, translation: terminal.artifact, version: 'translation' } : s);
    } catch (error) {
      if (valid()) alert(`翻译失败: ${error.message}`);
    } finally {
      session.translating = false;
      if (valid()) setState(s => ({ ...s, translating: false }));
    }
  }, []);
  const selectVersion = useCallback(version => setState(s => ({ ...s, version: version === 'translation' && s.translation ? 'translation' : 'original' })), []);
  const visible = state.generation === generation ? state : empty;
  return { ...visible, content: visible.version === 'translation' ? visible.translation?.bilingual_body : visible.original, translateArticle, selectVersion };
}

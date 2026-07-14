'use client';
// components/strategic-radar/CorpusPanel.jsx — the 语料与证据 section
// (requirement §12.4). Lists the immutable baseline corpus manifests grouped
// by doc_type (基线 / 总览 / 纠正 / 战略文档), each showing its title,
// doc_type badge, captured_at, superseded badge and link count. Selecting a
// manifest fetches the full document (?corpus_id=…) and renders its raw
// content in a preformatted viewer — NEVER inline in a card, and without
// pulling in a markdown dependency (requirement §12.6: no flooding).
//
// Session-only, same-origin fetches (Supabase session cookie flows
// automatically). This component never sends a NEXT_PUBLIC_* token or a
// forgeable auth header (security ruling 2026-07-11).

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { groupCorpusByType, CORPUS_DOC_TYPES } from './logic.js';

const SECTION = {
  background: 'var(--glass)',
  border: '1px solid var(--border-glow)',
  borderRadius: 'var(--radius-lg)',
  padding: '14px 16px',
};
const H = {
  margin: '0 0 12px',
  fontSize: 12,
  fontWeight: 700,
  letterSpacing: '0.08em',
  textTransform: 'uppercase',
  color: 'var(--text-dim)',
};
const BADGE = {
  fontSize: 10,
  fontWeight: 700,
  letterSpacing: '0.04em',
  padding: '2px 7px',
  borderRadius: 'var(--radius-sm)',
  border: '1px solid var(--border)',
  color: 'var(--text-dim)',
  whiteSpace: 'nowrap',
};
const MUTED = { fontSize: 12, color: 'var(--text-dim)', margin: 0 };

export default function CorpusPanel() {
  const t = useTranslations('strategicRadar');
  const [documents, setDocuments] = useState(null); // null=loading, []=empty
  const [selected, setSelected] = useState(null); // { document, links, superseded_by }
  const [selectedId, setSelectedId] = useState(null);
  const [viewerBusy, setViewerBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/strategic-radar/corpus');
        if (cancelled) return;
        setDocuments(res.ok ? (await res.json()).documents || [] : []);
      } catch {
        if (!cancelled) setDocuments([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const openDoc = useCallback(async (corpusId) => {
    setSelectedId(corpusId);
    setSelected(null);
    setViewerBusy(true);
    try {
      const res = await fetch(`/api/strategic-radar/corpus?corpus_id=${encodeURIComponent(corpusId)}`);
      setSelected(res.ok ? await res.json() : null);
    } catch {
      setSelected(null);
    } finally {
      setViewerBusy(false);
    }
  }, []);

  const groups = groupCorpusByType(documents || []);
  const isEmpty = documents !== null && documents.length === 0;

  return (
    <section aria-label={t('corpusTitle')} style={SECTION}>
      <h2 style={H}>{t('corpusTitle')}</h2>

      {documents === null ? (
        <p style={MUTED}>{t('state_loading')}</p>
      ) : isEmpty ? (
        <p style={MUTED}>{t('corpus_empty')}</p>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 14 }}>
          <style>{`
            .sr-corpus-body { display: grid; grid-template-columns: minmax(0, 300px) minmax(0, 1fr); gap: 14px; align-items: start; }
            @media (max-width: 720px) { .sr-corpus-body { grid-template-columns: 1fr; } }
          `}</style>
          <div className="sr-corpus-body">
            {/* manifest list, grouped by doc_type */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {CORPUS_DOC_TYPES.map((dt) => {
                const rows = groups[dt] || [];
                if (rows.length === 0) return null;
                return (
                  <div key={dt}>
                    <h3 style={{ ...H, margin: '0 0 6px', fontSize: 11 }}>{t(`corpus_doc_type_${dt}`)}</h3>
                    <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {rows.map((doc) => (
                        <li key={doc.corpus_id}>
                          <button
                            type="button"
                            onClick={() => openDoc(doc.corpus_id)}
                            aria-pressed={selectedId === doc.corpus_id}
                            style={{
                              width: '100%', textAlign: 'left', minHeight: 44,
                              background: selectedId === doc.corpus_id ? 'var(--primary-glow, rgba(255,255,255,0.06))' : 'rgba(255,255,255,0.03)',
                              border: `1px solid ${selectedId === doc.corpus_id ? 'var(--primary)' : 'var(--border)'}`,
                              borderRadius: 'var(--radius-md)', color: 'var(--text)', fontSize: 12,
                              padding: '8px 10px', cursor: 'pointer', fontFamily: 'var(--font-body)',
                            }}
                          >
                            <span style={{ display: 'block', fontWeight: 600, marginBottom: 4 }}>{doc.title}</span>
                            <span style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                              <span style={BADGE}>{t(`corpus_doc_type_${doc.doc_type}`) || doc.doc_type}</span>
                              {doc.captured_at && (
                                <span style={{ fontSize: 10, color: 'var(--text-dim)' }}>{String(doc.captured_at).slice(0, 10)}</span>
                              )}
                              {doc.superseded_by && (
                                <span style={{ ...BADGE, color: 'var(--yellow)', borderColor: 'var(--yellow)' }}>{t('corpus_superseded')}</span>
                              )}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </div>

            {/* full-content viewer (preformatted, never inline in a card) */}
            <div style={{ background: 'var(--bg-2, rgba(255,255,255,0.02))', border: '1px solid var(--border)', borderRadius: 'var(--radius-md)', padding: '12px 14px', minHeight: 120 }}>
              {!selectedId ? (
                <p style={MUTED}>{t('corpus_view')}</p>
              ) : viewerBusy ? (
                <p style={MUTED}>{t('state_loading')}</p>
              ) : selected?.document ? (
                <>
                  <h3 style={{ margin: '0 0 6px', fontSize: 14, fontWeight: 700, color: 'var(--text)' }}>{selected.document.title}</h3>
                  <p style={{ ...MUTED, marginBottom: 10 }}>
                    {t('corpus_links_count', { count: (selected.links || []).length })}
                    {selected.document.content_hash ? ` · ${String(selected.document.content_hash).slice(0, 12)}` : ''}
                  </p>
                  <pre
                    style={{
                      margin: 0, maxHeight: 420, overflow: 'auto', fontSize: 12, lineHeight: 1.55,
                      whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: 'var(--text)',
                      fontFamily: 'var(--font-mono, monospace)',
                    }}
                  >
                    {selected.document.content}
                  </pre>
                </>
              ) : (
                <p style={MUTED}>{t('error_generic')}</p>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

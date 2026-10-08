'use client';
import { ytId, fl, ago } from './helpers';
import { I } from './icons';
import { S } from './styles';
import { useEffect } from 'react';
import { VerdictBadge } from './VerdictBadge.jsx';
import { markVerdictSeen, useLabellingMode } from './useLabellingMode.js';

export { VerdictBadge };

// Ranked search (knowledge loop item 5): which fields matched, and a plain-text snippet.
const FIELD_LABELS = { title: '标题', analysis: 'Brain 分析', body: '正文', semantic: '语义相关' };
function SearchMatch({ search, savedId }) {
  const [labelling, , ready] = useLabellingMode();
  // A snippet may quote the Brain analysis: hidden in blind labelling mode, and counted as an
  // exposure (the later before label is not blind) when shown.
  const fromAnalysis = !!search?.snippet && !!search?.fields?.includes('analysis');
  const showSnippet = !!search?.snippet && (!fromAnalysis || (ready && !labelling));
  useEffect(() => { if (fromAnalysis && showSnippet) markVerdictSeen(savedId); }, [fromAnalysis, showSnippet, savedId]);
  if (!search?.fields?.length) return null;
  const fields = search.fields.map((f) => FIELD_LABELS[f]).filter(Boolean).join('、');
  return (
    <p data-search-match style={{ ...S.itemSummary, opacity: 0.85 }}>
      <span style={{ color: 'var(--primary)', fontWeight: 600 }}>命中：{fields}</span>
      {showSnippet && <span>　{search.snippet}</span>}
    </p>
  );
}

// ── List Item ──
export default function ListItem({ article, active, onClick, onToggleRead, onToggleStar }) {
  const vid = ytId(article.url);
  return (
    <div
      style={{ ...S.item, background: active ? 'rgba(78,205,196,0.08)' : 'transparent', borderLeft: active ? '3px solid var(--primary)' : '3px solid transparent' }}
      onClick={onClick}
    >
      <div style={S.itemTop}>
        <button
          style={{ ...S.itemCheck, color: article.read_at ? 'var(--primary)' : 'rgba(232,230,225,0.2)' }}
          onClick={(e) => { e.stopPropagation(); onToggleRead(article); }}
        >
          {article.read_at ? <I.Check /> : <I.Circle />}
        </button>
        <h3 style={{ ...S.itemTitle, opacity: article.read_at && !active ? 0.45 : 1, fontWeight: article.read_at ? 400 : 600 }}>
          {vid && <span style={S.ytBadge}><I.Play /></span>}
          {article.title || '无标题'}
        </h3>
        <button
          style={{ ...S.itemCheck, color: article.starred_at ? 'var(--yellow)' : 'rgba(232,230,225,0.1)', flexShrink: 0 }}
          onClick={(e) => { e.stopPropagation(); onToggleStar(article); }}
          title={article.starred_at ? '取消收藏' : '收藏'}
        >
          <I.Star filled={!!article.starred_at} />
        </button>
      </div>
      {article.summary && (
        <p style={S.itemSummary}>{article.summary}</p>
      )}
      <SearchMatch search={article.search} savedId={article.id} />
      <div style={S.itemMeta}>
        <VerdictBadge machine={article.machine} savedId={article.id} />
        <span style={S.itemFolder}>{fl(article.obsidian_path?.split('/')[0] || '00-inbox')}</span>
        <span style={S.itemTime}>{ago(article.created_at)}</span>
      </div>
      {article.tags?.length > 0 && (
        <div style={S.itemTags}>
          {article.tags.slice(0, 4).map(t => <span key={t} style={S.itemTag}>{t}</span>)}
          {article.tags.length > 4 && <span style={S.itemTagMore}>+{article.tags.length - 4}</span>}
        </div>
      )}
    </div>
  );
}

'use client';
import { ytId, fl, ago } from './helpers';
import { I } from './icons';
import { S } from './styles';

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
      <div style={S.itemMeta}>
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

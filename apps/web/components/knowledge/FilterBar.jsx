'use client';
import { fl } from './helpers';
import { I } from './icons';
import { S } from './styles';

// ── Search + filter controls ──
export default function FilterBar({
  searchInput, setSearchInput, onSearch,
  activeStatus, setActiveStatus,
  activeFolder, setActiveFolder,
  activeTag, setActiveTag,
  activeCorpusState, setActiveCorpusState,
  activeActionState, setActiveActionState,
  setPage, filters, hasFilters, clearFilters,
}) {
  return (
    <>
      {/* Search */}
      <form onSubmit={onSearch} style={S.searchForm}>
        <div style={S.searchBox}>
          <I.Search />
          <input style={S.searchInp} placeholder="搜索..." value={searchInput} onChange={e => setSearchInput(e.target.value)} />
        </div>
      </form>

      {/* Filters */}
      <div style={S.filterRow}>
        <select style={S.sel} value={activeStatus} onChange={e => { setActiveStatus(e.target.value); setPage(1); }}>
          <option value="">全部</option><option value="unread">未读</option><option value="read">已读</option><option value="starred">收藏</option><option value="archived">归档</option>
        </select>
        {setActiveCorpusState && (
          <select style={S.sel} value={activeCorpusState} onChange={e => { setActiveCorpusState(e.target.value); setPage(1); }}>
            <option value="">语料状态</option><option value="pending">待入语料</option><option value="ready">已入语料</option><option value="skipped">跳过语料</option>
          </select>
        )}
        {setActiveActionState && (
          <select style={S.sel} value={activeActionState} onChange={e => { setActiveActionState(e.target.value); setPage(1); }}>
            <option value="">行动状态</option><option value="pending">待判断</option><option value="converted">已行动化</option><option value="dismissed">已忽略</option>
          </select>
        )}
        <select style={S.sel} value={activeFolder} onChange={e => { setActiveFolder(e.target.value); setPage(1); }}>
          <option value="">目录</option>
          {filters.folders.map(f => <option key={f} value={f}>{fl(f)}</option>)}
        </select>
        <select style={S.sel} value={activeTag} onChange={e => { setActiveTag(e.target.value); setPage(1); }}>
          <option value="">标签</option>
          {filters.tags.map(t => <option key={t} value={t}>{t}</option>)}
        </select>
        {hasFilters && <button style={S.clearBtn} onClick={clearFilters}>✕</button>}
      </div>
    </>
  );
}

'use client';
import { knowledgeReaderMutation } from '../../lib/local/knowledge-reader-status.js';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useReaderSelection } from '../../components/knowledge/useReaderSelection.js';
import { useDigestReader } from '../../components/knowledge/useDigestReader.js';
import { useTranslationReader } from '../../components/knowledge/useTranslationReader.js';
import knowledgeRepo from '../../lib/local/repos/knowledge';
import outbox from '../../lib/local/outbox';
import { getScopeUserId } from '../../lib/local/scope';
import { ensureScope } from '../../lib/local/session-scope';
import { enqueueKnowledgeAction } from '../../lib/local/knowledge-bridge';
import { TOKEN, hdrs } from '../../components/knowledge/helpers';
import { I } from '../../components/knowledge/icons';
import { S } from '../../components/knowledge/styles';
import { useTts } from '../../components/knowledge/useTts';
import ReadingPanel from '../../components/knowledge/ReadingPanel';
import ListItem from '../../components/knowledge/ListItem';
import LoadAllButton from '../../components/knowledge/LoadAllButton';
import Pager from '../../components/knowledge/Pager';
import FilterBar from '../../components/knowledge/FilterBar';
import WorkspaceSwitcher from '../../components/knowledge/WorkspaceSwitcher';

// ── Main ──
export default function KnowledgePage() {
  const [articles, setArticles] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [filters, setFilters] = useState({ tags: [], folders: [] });
  const [pendingReviewCount, setPendingReviewCount] = useState(0);
  // Reader three-column layout: the article list can be hidden while reading (desktop only).
  const [listOpen, setListOpen] = useState(true);
  useEffect(() => { try { setListOpen(window.localStorage.getItem('pa.reader.list') !== 'closed'); } catch { /* default open */ } }, []);
  const toggleList = useCallback((open) => {
    setListOpen(open);
    try { window.localStorage.setItem('pa.reader.list', open ? 'open' : 'closed'); } catch { /* per-viewer convenience only */ }
  }, []);
  const [saveError, setSaveError] = useState('');

  const { selectedId, setSelectedId: selectArticle, selectedPatch, patchSelected } = useReaderSelection();
  const personalDirty = useRef(false);
  const onPersonalDirty = useCallback(value => { personalDirty.current = value; }, []);
  const setSelectedId = useCallback(id => {
    if (personalDirty.current && !window.confirm('个人记录尚未保存或保存结果未确认。确定离开这篇文章？')) return;
    personalDirty.current = false; selectArticle(id);
  }, [selectArticle]);
  const reader = useTranslationReader(selectedId, hdrs, knowledgeRepo);
  const { content, loading: contentLoading, translating, translateArticle } = reader;

  const [activeFolder, setActiveFolder] = useState('');
  const [activeTag, setActiveTag] = useState('');
  const [activeStatus, setActiveStatus] = useState('');
  const [activeCorpusState, setActiveCorpusState] = useState('');
  const [activeActionState, setActiveActionState] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  // Spend admission (second-user design §3.5): when the embedding quota is used up the list keeps
  // its keyword hits and the server says why the semantic half is missing.
  const [semanticQuota, setSemanticQuota] = useState(null);
  const [searchInput, setSearchInput] = useState('');
  // Active workspace (from the switcher). Only ORG workspaces filter the list;
  // personal keeps the full library. Compare by id so the fetch memo is stable.
  const [activeWorkspace, setActiveWorkspace] = useState(null);
  const handleWorkspaceChange = useCallback((ws) => { setActiveWorkspace(ws); setPage(1); }, []);
  const workspaceFilterId = activeWorkspace?.kind === 'org' ? activeWorkspace.id : null;

  // Responsive
  const [isMobile, setIsMobile] = useState(false);
  useEffect(() => {
    const check = () => setIsMobile(window.innerWidth <= 700);
    check();
    window.addEventListener('resize', check);
    return () => window.removeEventListener('resize', check);
  }, []);

  const fetchArticles = useCallback(async () => {
    setLoading(true);
    const filterShape = {
      folder: activeFolder || undefined,
      tag: activeTag || undefined,
      status: activeStatus || undefined,
      corpus_state: activeCorpusState || undefined,
      action_state: activeActionState || undefined,
      q: searchQuery || undefined,
    };

    // L1 cache prelude: paint whatever we have offline, then revalidate.
    // Cache filtering is best-effort (server still owns authoritative
    // pagination/filter), so we only use it when articles state is empty.
    // Skip the offline-cache prelude under a workspace filter — the cache holds
    // the full personal library and would briefly paint the wrong set.
    if (!workspaceFilterId) {
      try {
        const cached = await knowledgeRepo.getCachedArticles(filterShape);
        if (cached.articles.length > 0) {
          setArticles(cached.articles);
          setFilters(cached.filters);
          // Don't set total/pages from cache — server response will overwrite.
        }
      } catch { /* ignore cache failure */ }
    }

    try {
      const p = new URLSearchParams({ page: String(page), limit: '20' });
      if (activeFolder) p.set('folder', activeFolder);
      if (activeTag) p.set('tag', activeTag);
      if (activeStatus) p.set('status', activeStatus);
      if (activeCorpusState) p.set('corpus_state', activeCorpusState);
      if (activeActionState) p.set('action_state', activeActionState);
      if (searchQuery) p.set('q', searchQuery);
      if (workspaceFilterId) p.set('workspace', workspaceFilterId);
      // The response belongs to the account that made the request (I10): resolve the account first
      // (a null requester would drop the very first list once the scope settles), drop it after a switch.
      await ensureScope();
      const requester = getScopeUserId();
      const res = await fetch(`/api/knowledge-list?${p}`, { headers: hdrs });
      if (!res.ok) throw new Error('fail');
      const data = await res.json();
      if (getScopeUserId() !== requester) return;
      setArticles(data.articles || []);
      setSemanticQuota(data.search?.semantic_quota || null);
      setTotal(data.total || 0);
      setPages(data.pages || 1);
      setFilters(data.filters || { tags: [], folders: [] });
      setPendingReviewCount(data.pending_review_count || 0);
      knowledgeRepo.replaceArticles(data.articles || [], { userId: requester }).catch(() => {});
    } catch (e) { console.error(e); }
    finally { setLoading(false); }
  }, [page, activeFolder, activeTag, activeStatus, activeCorpusState, activeActionState, searchQuery, workspaceFilterId]);

  useEffect(() => { fetchArticles(); }, [fetchArticles]);

  // Persist the intent before optimistic UI/cache changes; no network wait.
  // dedupeBucket 区分 read/star/archive，避免 toggleRead 和 toggleStar 的 patch 互相覆盖。
  const enqueueKnowledgeMutation = useCallback(async (id, status, revision) => {
    try {
      if (process.env.NEXT_PUBLIC_PA_BRIDGE_ENABLED === 'on') {
        await enqueueKnowledgeAction({ id, status, revision });
        setSaveError('');
        outbox.replay({ fetcher: fetch }).then(result => {
          if (result.dead || result.blocked) setSaveError('操作未同步：请检查同步状态，刷新列表后处理冲突。');
        }).catch(() => {});
        return true;
      }
      const seq = await outbox.enqueue(knowledgeReaderMutation(id, status, hdrs));
      if (seq == null) throw new Error('无法将阅读操作保存到本地队列');
      setSaveError('');
      outbox.replay({ fetcher: fetch }).catch(() => {});
      return true;
    } catch (error) {
      console.error(error);
      setSaveError('保存失败，本次操作未保存。请重试，或允许此网站存储数据后刷新页面；若仍失败，请换用新版浏览器。');
      return false;
    }
  }, []);

  const toggleRead = useCallback(async (article, force) => {
    const ns = force ? 'read' : (article.read_at ? 'unread' : 'read');
    if (force && article.read_at) return;
    if (!await enqueueKnowledgeMutation(article.id, ns, article.bridge_revision)) return;
    const nextReadAt = ns === 'read' ? new Date().toISOString() : null;
    setArticles(prev => prev.map(a => a.id === article.id ? { ...a, read_at: nextReadAt } : a));
    patchSelected(article.id, { read_at: nextReadAt });
    knowledgeRepo.patchArticle(article.id, { read_at: nextReadAt }).catch(() => {});
  }, [enqueueKnowledgeMutation, patchSelected]);

  const archiveArticle = useCallback(async (article) => {
    if (!await enqueueKnowledgeMutation(article.id, 'archive', article.bridge_revision)) return;
    setArticles(prev => prev.filter(a => a.id !== article.id));
    setSelectedId(null);
    // An off-page selection may be outside the current filter. Keep the
    // filtered count until server revalidation instead of subtracting blindly.
    if (articles.some(a => a.id === article.id)) setTotal(t => Math.max(0, t - 1));
    knowledgeRepo.removeArticle(article.id).catch(() => {});
  }, [enqueueKnowledgeMutation, setSelectedId, articles]);

  const toggleStar = useCallback(async (article) => {
    const ns = article.starred_at ? 'unstar' : 'star';
    if (!await enqueueKnowledgeMutation(article.id, ns, article.bridge_revision)) return;
    const nextStarredAt = ns === 'star' ? new Date().toISOString() : null;
    setArticles(prev => prev.map(a => a.id === article.id ? { ...a, starred_at: nextStarredAt } : a));
    patchSelected(article.id, { starred_at: nextStarredAt });
    knowledgeRepo.patchArticle(article.id, { starred_at: nextStarredAt }).catch(() => {});
  }, [enqueueKnowledgeMutation, patchSelected]);

  const digestReader = useDigestReader(selectedId, hdrs, reader.source,
    reader.loading ? undefined : reader.original, reader.loadedArticle?.user_id);
  const digest = reader.loadedArticle?.digest || null;
  useEffect(() => {
    const data = reader.loadedArticle;
    if (!data) return;
    if (data.summary) setArticles(prev => prev.map(a => a.id === selectedId && !a.summary ? { ...a, summary: data.summary } : a));
  }, [reader.loadedArticle, selectedId]);
  const { ttsState, progress: ttsProgress, speed, voice: ttsVoice, startTts, pauseTts, resumeTts, stopTts, seekTo, skipForward, cycleSpeed, changeVoice } = useTts();

  // Digest follows the committed reader session; stop TTS when switching articles
  useEffect(() => { stopTts(); }, [selectedId, stopTts]);

  const handleTtsToggle = useCallback(() => {
    if (ttsState === 'loading') return;
    if (ttsState === 'playing') { pauseTts(); return; }
    if (ttsState === 'paused') { resumeTts(); return; }
    if (content) startTts(content);
  }, [ttsState, content, pauseTts, resumeTts, startTts]);

  const handleSearch = (e) => { e.preventDefault(); setSearchQuery(searchInput); setPage(1); };
  const clearFilters = () => { setActiveFolder(''); setActiveTag(''); setActiveStatus(''); setActiveCorpusState(''); setActiveActionState(''); setSearchQuery(''); setSearchInput(''); setPage(1); };
  const hasFilters = activeFolder || activeTag || activeStatus || activeCorpusState || activeActionState || searchQuery;
  const selectedArticle = articles.find(a => a.id === selectedId)
    || (reader.loadedArticle?.id === selectedId ? reader.loadedArticle : null);
  const selected = useMemo(() => selectedArticle ? { ...selectedArticle, ...selectedPatch } : null, [selectedArticle, selectedPatch]);
  const openingMessage = selectedId && !selected && (
    <div role="status" style={S.readerEmpty}>
      <p>{contentLoading ? '正在打开文章…' : '文章无法打开，请确认登录状态或文章是否仍然可用。'}</p>
      <button type="button" onClick={() => setSelectedId(null)}>关闭文章</button>
    </div>
  );


  const saveFailure = saveError && (
    <div role="alert" style={{ position: 'fixed', top: 12, left: 16, right: 16, zIndex: 300, padding: 12, background: '#3b2026', color: '#ffd3d3', borderRadius: 8 }}>
      {saveError}
      <button type="button" onClick={() => setSaveError('')} style={{ marginLeft: 12 }}>关闭</button>
    </div>
  );

  if (isMobile && openingMessage) return <>{saveFailure}{openingMessage}</>;

  // ── Mobile: show reading view fullscreen ──
  if (isMobile && selected) {
    return (
      <>
      {saveFailure}
      <ReadingPanel
        article={selected}
        content={content}
        machineOriginal={reader.loading ? undefined : reader.original}
        machineSource={reader.source}
        machineAccount={reader.loadedArticle?.user_id}
        onPersonalDirty={onPersonalDirty}
        loading={contentLoading}
        onClose={() => setSelectedId(null)}
        onToggleRead={toggleRead}
        onArchive={archiveArticle}
        onToggleStar={toggleStar}
        onTranslate={translateArticle}
        translating={translating}
        translation={reader.translation}
        translationStatus={reader.translationStatus}
        contentVersion={reader.version}
        onContentVersion={reader.selectVersion}
        digest={digest}
        digestReader={digestReader}
        onTtsToggle={handleTtsToggle}
        onTtsStop={stopTts}
        ttsState={ttsState}
        ttsProps={{ progress: ttsProgress, speed, voice: ttsVoice, seekTo, skipForward, cycleSpeed, changeVoice }}
        isMobile
      />
      </>
    );
  }

  return (
    <div style={S.shell}>
      {saveFailure}
      {/* ── Left Panel: List (hidden while reading when the reader collapses it) ── */}
      <div hidden={!isMobile && !!selected && !listOpen} style={{ ...(isMobile ? S.listFull : S.listPanel), ...(!isMobile && selected && !listOpen ? { display: 'none' } : {}) }}>
        {/* Header */}
        <div style={S.listHeader}>
          <div style={S.listHeaderTop}>
            <a href="/" style={S.homeLink}><I.Home /></a>
            <h1 style={S.listTitle}><I.Book width={16} height={16} /> 知识库</h1>
            <a href="/knowledge/today" style={{color:"#256d5b",fontSize:14}}>今日阅读 →</a>
            <LoadAllButton inboxToken={TOKEN} isMobile={isMobile} />
            <a href="/review?lane=knowledge" style={{ ...S.homeLink, width: 'auto', padding: '0 8px', gap: 4, fontSize: 11, textDecoration: 'none' }}>待判断 {pendingReviewCount}</a>
            <span style={S.listCount}>{total}</span>
          </div>

          {/* Workspace switcher (M4 enterprise-view) — switching an org workspace filters the list */}
          <WorkspaceSwitcher onChange={handleWorkspaceChange} />

          {/* Search + Filters */}
          <FilterBar
            searchInput={searchInput}
            setSearchInput={setSearchInput}
            onSearch={handleSearch}
            activeStatus={activeStatus}
            setActiveStatus={setActiveStatus}
            activeCorpusState={activeCorpusState}
            setActiveCorpusState={setActiveCorpusState}
            activeActionState={activeActionState}
            setActiveActionState={setActiveActionState}
            activeFolder={activeFolder}
            setActiveFolder={setActiveFolder}
            activeTag={activeTag}
            setActiveTag={setActiveTag}
            setPage={setPage}
            filters={filters}
            hasFilters={hasFilters}
            clearFilters={clearFilters}
          />
        </div>

        {/* Article list */}
        <div style={S.listScroll}>
          {searchQuery && semanticQuota && !loading ? (
            <div data-testid="semantic-quota" role="status" style={{ margin: '8px 12px 0', padding: '6px 10px', borderRadius: 6, background: '#fff7e6', color: '#8a5a00', fontSize: 12 }}>
              {semanticQuota.message || '今日额度已用完'}：只显示关键词匹配，语义相关文章明天恢复。
            </div>
          ) : null}
          {loading ? (
            <div style={S.empty}>加载中...</div>
          ) : articles.length === 0 ? (
            <div style={S.empty}>{hasFilters ? '无匹配' : '暂无文章'}</div>
          ) : (
            articles.map(a => (
              <ListItem
                key={a.id}
                article={a}
                active={selectedId === a.id}
                onClick={() => setSelectedId(selectedId === a.id ? null : a.id)}
                onToggleRead={toggleRead}
                onToggleStar={toggleStar}
              />
            ))
          )}

          {/* Pagination — 2026-05-16 added First/Last buttons (design doc 25) */}
          {pages > 1 && <Pager page={page} pages={pages} setPage={setPage} />}
        </div>
      </div>

      {/* ── Right Panel: Reader (desktop only) ── */}
      {!isMobile && (
        selected ? (
          <ReadingPanel
            article={selected}
            content={content}
        machineOriginal={reader.loading ? undefined : reader.original}
        machineSource={reader.source}
        machineAccount={reader.loadedArticle?.user_id}
        onPersonalDirty={onPersonalDirty}
            loading={contentLoading}
            onClose={() => setSelectedId(null)}
            onToggleRead={toggleRead}
            onArchive={archiveArticle}
            onToggleStar={toggleStar}
            onTranslate={translateArticle}
            translating={translating}
            translation={reader.translation}
            translationStatus={reader.translationStatus}
            contentVersion={reader.version}
            onContentVersion={reader.selectVersion}
            digest={digest}
            digestReader={digestReader}
            onTtsToggle={handleTtsToggle}
            onTtsStop={stopTts}
            ttsState={ttsState}
            ttsProps={{ progress: ttsProgress, speed, voice: ttsVoice, seekTo, skipForward, cycleSpeed, changeVoice }}
            isMobile={false}
            listOpen={listOpen}
            onToggleList={toggleList}
          />
        ) : (
          openingMessage || <div style={S.readerEmpty}>
            <I.Book width={40} height={40} stroke="rgba(232,230,225,0.1)" />
            <p style={S.readerEmptyText}>选择一篇文章开始阅读</p>
          </div>
        )
      )}
    </div>
  );
}

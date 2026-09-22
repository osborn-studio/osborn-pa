'use client';
import { useState, useEffect, useCallback } from 'react';
import knowledgeRepo from '../../lib/local/repos/knowledge';
import outbox from '../../lib/local/outbox';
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
  const [mutationError, setMutationError] = useState(null);
  const [articles, setArticles] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [filters, setFilters] = useState({ tags: [], folders: [] });
  const [pendingReviewCount, setPendingReviewCount] = useState(0);

  const [selectedId, setSelectedId] = useState(null);
  const [content, setContent] = useState(null);
  const [contentLoading, setContentLoading] = useState(false);

  const [activeFolder, setActiveFolder] = useState('');
  const [activeTag, setActiveTag] = useState('');
  const [activeStatus, setActiveStatus] = useState('');
  const [activeCorpusState, setActiveCorpusState] = useState('');
  const [activeActionState, setActiveActionState] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [requestedOpenId, setRequestedOpenId] = useState(null);
  // Active workspace (from the switcher). Only ORG workspaces filter the list;
  // personal keeps the full library. Compare by id so the fetch memo is stable.
  const [activeWorkspace, setActiveWorkspace] = useState(null);
  const workspaceFilterId = activeWorkspace?.kind === 'org' ? activeWorkspace.id : null;

  // Responsive
  const [isMobile, setIsMobile] = useState(false);
  useEffect(() => {
    const check = () => setIsMobile(window.innerWidth <= 700);
    check();
    window.addEventListener('resize', check);
    return () => window.removeEventListener('resize', check);
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setRequestedOpenId(params.get('open'));
  }, []);

  const fetchArticles = useCallback(async () => {
    if (!TOKEN) return;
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
      const res = await fetch(`/api/knowledge-list?${p}`, { headers: hdrs });
      if (!res.ok) throw new Error('fail');
      const data = await res.json();
      setArticles(data.articles || []);
      setTotal(data.total || 0);
      setPages(data.pages || 1);
      setFilters(data.filters || { tags: [], folders: [] });
      setPendingReviewCount(data.pending_review_count || 0);
      knowledgeRepo.replaceArticles(data.articles || []).catch(() => {});
      if (requestedOpenId && !selectedId) {
        const found = (data.articles || []).find((article) => article.id === requestedOpenId);
        if (found) setSelectedId(requestedOpenId);
      }
    } catch (e) { console.error(e); }
    finally { setLoading(false); }
  }, [page, activeFolder, activeTag, activeStatus, activeCorpusState, activeActionState, searchQuery, workspaceFilterId, requestedOpenId, selectedId]);

  useEffect(() => { fetchArticles(); }, [fetchArticles]);

  useEffect(() => {
    const url = new URL(window.location.href);
    if (selectedId) url.searchParams.set('open', selectedId);
    else url.searchParams.delete('open');
    window.history.replaceState({}, '', url);
  }, [selectedId]);

  // Load content when selecting — L1 cached body first for offline reading
  useEffect(() => {
    if (!selectedId) { setContent(null); return; }
    setContentLoading(true);
    setContent(null);
    let cancelled = false;

    (async () => {
      try {
        const cachedBody = await knowledgeRepo.getCachedArticleContent(selectedId);
        if (!cancelled && cachedBody) {
          setContent(cachedBody);
        }
      } catch { /* ignore */ }
    })();

    fetch(`/api/knowledge-content?id=${selectedId}`, { headers: hdrs })
      .then(r => r.json())
      .then(d => {
        if (cancelled) return;
        const body = d.content || d.summary || null;
        setContent(body);
        if (body) knowledgeRepo.setArticleContent(selectedId, body).catch(() => {});
        // Load pre-generated digest if available
        if (d.digest) setDigest(d.digest);
        // Also update summary if it came from vault
        if (d.summary) {
          setArticles(prev => prev.map(a => a.id === selectedId && !a.summary ? { ...a, summary: d.summary } : a));
        }
      })
      .catch(() => { if (!cancelled) setContent(prev => prev || null); })
      .finally(() => { if (!cancelled) setContentLoading(false); });

    return () => { cancelled = true; };
  }, [selectedId]);

  // Phase B: knowledge mutations 走 outbox。Optimistic UI + IDB → enqueue → 立即尝试 replay。
  // dedupeBucket 区分 read/star/archive，避免 toggleRead 和 toggleStar 的 patch 互相覆盖。
  const enqueueKnowledgeMutation = useCallback(async (id, status, revision) => {
    if (process.env.NEXT_PUBLIC_PA_BRIDGE_ENABLED === 'on') {
      await enqueueKnowledgeAction({ id, status, revision, headers: hdrs });
      outbox.replay({ fetcher: fetch }).then(result => { if (result.dead || result.blocked) setMutationError('操作未同步：请在同步状态中检查并丢弃冲突操作，刷新列表后重新执行。'); }).catch(() => {});
      return;
    }
    await outbox.enqueue({
      entity: 'knowledge',
      op: 'patch',
      ref_id: id,
      dedupeBucket: status === 'star' || status === 'unstar' ? 'star'
        : status === 'archive' ? 'archive'
        : 'read',
      request: {
        url: '/api/knowledge-read',
        method: 'PATCH',
        headers: hdrs,
        body: { id, status },
      },
    });
    outbox.replay({ fetcher: fetch }).catch(() => {});
  }, []);

  const toggleRead = useCallback(async (article, force) => {
    const ns = force ? 'read' : (article.read_at ? 'unread' : 'read');
    if (force && article.read_at) return;
    try { await enqueueKnowledgeMutation(article.id, ns, article.bridge_revision); setMutationError(null); }
    catch (e) { setMutationError(e.message); return; }
    const nextReadAt = ns === 'read' ? new Date().toISOString() : null;
    setArticles(prev => prev.map(a => a.id === article.id ? { ...a, read_at: nextReadAt } : a));
    knowledgeRepo.patchArticle(article.id, { read_at: nextReadAt }).catch(() => {});

  }, [enqueueKnowledgeMutation]);

  const archiveArticle = useCallback(async (article) => {
    try { await enqueueKnowledgeMutation(article.id, 'archive', article.bridge_revision); setMutationError(null); }
    catch (e) { setMutationError(e.message); return; }
    setArticles(prev => prev.filter(a => a.id !== article.id));
    setSelectedId(null);
    setTotal(t => Math.max(0, t - 1));
    knowledgeRepo.removeArticle(article.id).catch(() => {});

  }, [enqueueKnowledgeMutation]);

  const toggleStar = useCallback(async (article) => {
    const ns = article.starred_at ? 'unstar' : 'star';
    try { await enqueueKnowledgeMutation(article.id, ns, article.bridge_revision); setMutationError(null); }
    catch (e) { setMutationError(e.message); return; }
    const nextStarredAt = ns === 'star' ? new Date().toISOString() : null;
    setArticles(prev => prev.map(a => a.id === article.id ? { ...a, starred_at: nextStarredAt } : a));
    knowledgeRepo.patchArticle(article.id, { starred_at: nextStarredAt }).catch(() => {});

  }, [enqueueKnowledgeMutation]);

  const [translating, setTranslating] = useState(false);
  const [digest, setDigest] = useState(null);
  const { ttsState, progress: ttsProgress, speed, voice: ttsVoice, startTts, pauseTts, resumeTts, stopTts, seekTo, skipForward, cycleSpeed, changeVoice } = useTts();

  // Stop TTS and clear digest when switching articles
  useEffect(() => { stopTts(); setDigest(null); }, [selectedId, stopTts]);

  const handleTtsToggle = useCallback(() => {
    if (ttsState === 'loading') return;
    if (ttsState === 'playing') { pauseTts(); return; }
    if (ttsState === 'paused') { resumeTts(); return; }
    if (content) startTts(content);
  }, [ttsState, content, pauseTts, resumeTts, startTts]);

  const translateArticle = useCallback(async (article) => {
    if (translating) return;
    setTranslating(true);
    try {
      const res = await fetch('/api/knowledge-translate', {
        method: 'POST', headers: hdrs, body: JSON.stringify({ id: article.id }),
      });
      if (!res.ok) { const e = await res.json().catch(() => ({})); alert(`翻译失败 (${res.status}): ${e.error || '请求超时或服务器错误'}`); return; }
      // SSE stream response — read until we get the final result
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
      }
      // Parse last SSE data line
      const lines = buf.split('\n').filter(l => l.startsWith('data: '));
      const last = lines[lines.length - 1];
      if (last) {
        const data = JSON.parse(last.slice(6));
        if (data.error) { alert(`翻译失败: ${data.error}`); return; }
        if (data.ok && data.content) { setContent(data.content); }
      }
    } catch (e) { console.error(e); alert('翻译请求失败'); }
    finally { setTranslating(false); }
  }, [translating]);

  const handleSearch = (e) => { e.preventDefault(); setSearchQuery(searchInput); setPage(1); };
  const clearFilters = () => { setActiveFolder(''); setActiveTag(''); setActiveStatus(''); setActiveCorpusState(''); setActiveActionState(''); setSearchQuery(''); setSearchInput(''); setPage(1); };
  const hasFilters = activeFolder || activeTag || activeStatus || activeCorpusState || activeActionState || searchQuery;
  const selected = articles.find(a => a.id === selectedId);

  if (!TOKEN) return <div style={S.shell}><p style={{ color: 'rgba(232,230,225,0.5)', textAlign: 'center', marginTop: 80 }}>未配置 INBOX_TOKEN</p></div>;

  // ── Mobile: show reading view fullscreen ──
  if (isMobile && selected) {
    return (
      <>
      {mutationError && <p role="alert">{mutationError}</p>}
      <ReadingPanel
        article={selected}
        content={content}
        loading={contentLoading}
        onClose={() => setSelectedId(null)}
        onToggleRead={toggleRead}
        onArchive={archiveArticle}
        onToggleStar={toggleStar}
        onTranslate={translateArticle}
        translating={translating}
        digest={digest}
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
      {mutationError && <p role="alert">{mutationError}</p>}
      {/* ── Left Panel: List ── */}
      <div style={isMobile ? S.listFull : S.listPanel}>
        {/* Header */}
        <div style={S.listHeader}>
          <div style={S.listHeaderTop}>
            <a href="/" style={S.homeLink}><I.Home /></a>
            <h1 style={S.listTitle}><I.Book width={16} height={16} /> 知识库</h1>
            <LoadAllButton inboxToken={TOKEN} isMobile={isMobile} />
            <a href="/review?lane=knowledge" style={{ ...S.homeLink, width: 'auto', padding: '0 8px', gap: 4, fontSize: 11, textDecoration: 'none' }}>待判断 {pendingReviewCount}</a>
            <span style={S.listCount}>{total}</span>
          </div>

          {/* Workspace switcher (M4 enterprise-view) — switching an org workspace filters the list */}
          <WorkspaceSwitcher onChange={(ws) => { setActiveWorkspace(ws); setPage(1); }} />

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
            loading={contentLoading}
            onClose={() => setSelectedId(null)}
            onToggleRead={toggleRead}
            onArchive={archiveArticle}
            onToggleStar={toggleStar}
            onTranslate={translateArticle}
            translating={translating}
            digest={digest}
            onTtsToggle={handleTtsToggle}
            onTtsStop={stopTts}
            ttsState={ttsState}
            ttsProps={{ progress: ttsProgress, speed, voice: ttsVoice, seekTo, skipForward, cycleSpeed, changeVoice }}
            isMobile={false}
          />
        ) : (
          <div style={S.readerEmpty}>
            <I.Book width={40} height={40} stroke="rgba(232,230,225,0.1)" />
            <p style={S.readerEmptyText}>选择一篇文章开始阅读</p>
          </div>
        )
      )}
    </div>
  );
}

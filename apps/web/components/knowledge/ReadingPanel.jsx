'use client';
import { useEffect, useState } from 'react';
import { ytId, fl, ago } from './helpers';
import { I } from './icons';
import { S } from './styles';
import ReaderDocument from './reader/ReaderDocument';
import DigestCard from './DigestCard';
import BrainResult from './BrainResult';
import MachineAnalysis from './MachineAnalysis';
import VerdictStrip from './VerdictStrip';
import TtsPlayerBar from './TtsPlayerBar';
import WorkspaceAssign from './WorkspaceAssign';
import PersonalArticleNotes from './PersonalArticleNotes';
import { useMachineAnalysis } from './useMachineAnalysis';
import ReadingOutcome from './ReadingOutcome';
import { markVerdictSeen, useLabellingMode } from './useLabellingMode.js';

// ── Reading Panel (Reader redesign 2026-09-28) ──
// Desktop: a top bar with every article action, the article column (only the article and one
// verdict strip) and the collapsible "我的记录" sidebar. Mobile: the article full screen with
// "我的记录" as a bottom sheet. The machine analysis is one shared instance for both surfaces.
const SIDEBAR_KEY = 'pa.reader.sidebar';
function readSidebarPreference() {
  try { return window.localStorage.getItem(SIDEBAR_KEY) !== 'closed'; } catch { return true; }
}
function writeSidebarPreference(open) {
  try { window.localStorage.setItem(SIDEBAR_KEY, open ? 'open' : 'closed'); } catch { /* per-viewer convenience only */ }
}
// Wraps onto a second row when the reader pane is narrow (e.g. 768px with the list open).
const bar = { minHeight: 56, flexShrink: 0, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 4, padding: '8px 12px', boxSizing: 'border-box', borderBottom: '1px solid var(--border)', background: 'var(--glass)', backdropFilter: 'blur(12px)', WebkitBackdropFilter: 'blur(12px)' };
const tool = { minWidth: 40, minHeight: 40, padding: '0 10px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, borderRadius: 8, border: 'none', background: 'transparent', color: 'var(--text)', fontSize: 13, cursor: 'pointer' };
const toggle = on => ({ ...tool, padding: 0, border: '1px solid var(--border-glow)', background: on ? 'var(--bg-3)' : 'transparent' });
const reading = { fontFamily: "'Noto Serif SC', 'Songti SC', Georgia, serif", fontSize: 17, lineHeight: 1.9, color: 'var(--text)', overflowWrap: 'break-word', wordBreak: 'break-word', maxWidth: '100%', overflow: 'hidden' };
const PanelIcon = ({ side }) => <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2" /><line x1={side === 'left' ? 9 : 15} y1="4" x2={side === 'left' ? 9 : 15} y2="20" /></svg>;

export default function ReadingPanel({ article, content, loading, machineOriginal, machineSource, machineAccount, onPersonalDirty, onClose, onToggleRead, onArchive, onToggleStar, onTranslate, translating, translation, translationStatus, contentVersion, onContentVersion, digest, digestReader, onTtsToggle, onTtsStop, ttsState, ttsProps, isMobile, listOpen, onToggleList }) {
  const vid = ytId(article.url);
  const folder = article.obsidian_path?.split('/')[0] || '00-inbox';
  const machineEnabled = process.env.NEXT_PUBLIC_BRAIN_MACHINE_ENABLED === 'on';
  const analysis = useMachineAnalysis({ savedId: article.id, originalBody: machineOriginal, sourcePins: machineSource, accountKey: machineAccount, enabled: machineEnabled });
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sheetOpen, setSheetOpen] = useState(false);
  // Blind labelling (knowledge loop item 9): until this article has a label, Brain's verdict stays
  // hidden in labelling mode (also while the label is still loading).
  const [labelling, , labellingReady] = useLabellingMode();
  const [outcome, setOutcome] = useState(null);
  useEffect(() => { setOutcome(null); }, [article.id]);
  const verdictHidden = machineEnabled && (labelling || !labellingReady) && !(outcome?.before_label || outcome?.after_label);
  // Showing the verdict strip or cloud analysis means a later before label is no longer blind.
  useEffect(() => { if (machineEnabled && !verdictHidden && analysis.artifact) markVerdictSeen(article.id); }, [machineEnabled, verdictHidden, analysis.artifact, article.id]);
  useEffect(() => { setSidebarOpen(readSidebarPreference()); }, []);
  const showSidebar = open => { setSidebarOpen(open); writeSidebarPreference(open); };
  const focus = () => { showSidebar(false); onToggleList?.(false); };

  const record = (
    <>
      <PersonalArticleNotes key={`${article.id}:${machineAccount || ""}`} savedId={article.id} accountKey={machineAccount} onDirtyChange={onPersonalDirty} />
      {machineEnabled && !verdictHidden && <MachineAnalysis key={article.id} analysis={analysis} />}
      {digestReader && <section aria-label="版本摘要" style={S.digestCard}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
          {!digestReader.artifact && <button style={{ ...S.digestBtn, minHeight: 44, opacity: digestReader.busy || !digestReader.enabled ? 0.5 : 1 }} disabled={digestReader.busy || !digestReader.enabled} onClick={digestReader.generate}>生成当前版本摘要</button>}
          <button style={{ ...S.digestBtn, minHeight: 44, opacity: digestReader.busy ? 0.5 : 1 }} disabled={digestReader.busy} onClick={digestReader.reload}>重新加载摘要</button>
        </div>
        <p role="status">{digestReader.busy ? '正在读取摘要…' : digestReader.message || (digestReader.artifact ? '当前版本 · 基于已保存正文' : '摘要不可用')}{!digestReader.enabled && !digestReader.artifact && !digestReader.busy ? ' · 生成尚未启用' : ''}</p>
        {digestReader.artifact && <DigestCard digest={digestReader.artifact.digest} versioned />}
      </section>}
      {/* Older AI digest or summary, when there is no cloud analysis for this article. */}
      {!analysis.artifact && (digest ? <DigestCard digest={digest} /> : article.summary ? (
        <div style={S.digestCard}>
          <div style={S.digestHeader}><I.Sparkle /> <span>AI 摘要</span></div>
          <p style={{ ...S.digestOneLiner, fontWeight: 400 }}>{article.summary}</p>
        </div>
      ) : null)}
      {process.env.NEXT_PUBLIC_PA_READER_BRIDGE_ENABLED === 'on' && <BrainResult key={article.id} article={article} />}
      <WorkspaceAssign article={article} />
    </>
  );

  const articleBody = (
    <>
      <h1 style={{ ...S.readerTitle, fontSize: isMobile ? 22 : 28, lineHeight: 1.35, margin: '0 0 12px' }}>{article.title || '无标题'}</h1>
      {(article.source_name || article.author) && (
        <div style={S.sourceInfo}>
          {article.source_name && <span style={S.sourceName}>{article.source_name}</span>}
          {article.author && <span style={S.sourceAuthor}>{article.source_name ? ' · ' : ''}{article.author}</span>}
        </div>
      )}
      <div style={S.readerMeta}>
        <span style={S.rMetaFolder}>{fl(folder)}</span>
        <span style={S.rMetaTime}>{ago(article.created_at)}</span>
        {article.channel && <span style={S.rMetaChannel}>{article.channel}</span>}
        {article.url && <a href={article.url} target="_blank" rel="noopener noreferrer" style={S.rMetaLink}><I.Ext /> 原文链接</a>}
      </div>
      {article.tags?.length > 0 && <div style={S.rTags}>{article.tags.map(t => <span key={t} style={S.rTag}>{t}</span>)}</div>}
      {/* Labels calibrate Brain's verdict, so they appear only with the cloud analysis enabled. */}
      {machineEnabled && <ReadingOutcome key={article.id} savedId={article.id} onChange={setOutcome} />}
      {!verdictHidden && <VerdictStrip analysis={analysis} />}
      {vid && (
        <div style={S.ytWrap}>
          <iframe src={`https://www.youtube.com/embed/${vid}?rel=0`} style={S.ytFrame} allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowFullScreen title="YouTube" />
        </div>
      )}
      {translation && (
        <div role="group" aria-label="阅读版本" data-source-revision={translation.revision_id} style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
          <button style={{ ...S.translateBtn, opacity: contentVersion === 'original' ? 1 : 0.6 }} aria-pressed={contentVersion === 'original'} onClick={() => onContentVersion('original')}>原文</button>
          <button style={{ ...S.translateBtn, opacity: contentVersion === 'translation' ? 1 : 0.6 }} aria-pressed={contentVersion === 'translation'} onClick={() => onContentVersion('translation')}>双语译文</button>
        </div>
      )}
      {(translationStatus === 'stale' || translationStatus === 'unavailable') && <p role="status" style={{ opacity: 0.65, fontSize: 12 }}>译文暂不可用，请重新加载后重试。</p>}
      {loading ? (
        <div style={S.contentLoading}>加载全文...</div>
      ) : content ? (
        <div style={reading}><ReaderDocument text={content} source={article.url} vaultImages /></div>
      ) : (
        <div style={S.noContent}>
          <p style={S.noContentText}>{article.source_type === 'bookmark' ? '内容未能抓取（来源可能有反爬虫保护）' : '全文内容尚未存储'}</p>
          {article.url && <a href={article.url} target="_blank" rel="noopener noreferrer" style={S.noContentLink}>在浏览器中打开原文阅读 →</a>}
        </div>
      )}
    </>
  );

  const tts = ttsState !== 'idle' && ttsProps && (
    <TtsPlayerBar ttsState={ttsState} progress={ttsProps.progress} speed={ttsProps.speed} voice={ttsProps.voice} onToggle={onTtsToggle} onStop={onTtsStop} onSeek={ttsProps.seekTo} onSkip={ttsProps.skipForward} onCycleSpeed={ttsProps.cycleSpeed} onChangeVoice={ttsProps.changeVoice} />
  );

  if (isMobile) {
    return (
      <div style={S.mobileReader}>
        <div style={S.mobileTopBar}>
          <button aria-label="关闭文章" style={S.backBtn} onClick={onClose}><I.Back /></button>
          <span style={S.mobileTopTitle}>{fl(folder)}</span>
          <button title={article.starred_at ? '取消收藏' : '收藏'} style={{ ...S.readToggle, color: article.starred_at ? 'var(--yellow)' : 'rgba(232,230,225,0.2)' }} onClick={() => onToggleStar(article)}><I.Star filled={!!article.starred_at} /></button>
          <button aria-label="归档" style={{ ...S.readToggle, color: 'rgba(232,230,225,0.3)' }} onClick={() => onArchive(article)}><I.Archive /></button>
          <button style={{ ...S.readToggle, color: translating ? 'var(--accent)' : 'rgba(232,230,225,0.3)', opacity: translating ? 0.6 : 1 }} aria-label="翻译为双语版本" onClick={() => !translating && onTranslate(article)} disabled={translating}><I.Translate /> {translating ? '…' : ''}</button>
          <button aria-label={ttsState === 'playing' ? '暂停朗读' : '朗读文章'} style={{ ...S.readToggle, color: ttsState !== 'idle' ? 'var(--primary)' : 'rgba(232,230,225,0.3)', opacity: ttsState === 'loading' ? 0.5 : 1 }} onClick={onTtsToggle} disabled={ttsState === 'loading' || !content}>
            {ttsState === 'playing' ? <I.Pause /> : ttsState === 'paused' ? <I.PlayFill /> : <I.Speaker />}
          </button>
          <button style={{ ...S.readToggle, color: article.read_at ? 'var(--primary)' : 'rgba(232,230,225,0.4)' }} onClick={() => onToggleRead(article)}>
            {article.read_at ? <I.Check /> : <I.Circle />}<span>{article.read_at ? '已读' : '未读'}</span>
          </button>
        </div>
        <div style={S.mobileScroll}>{articleBody}</div>
        {tts}
        {/* A block at the bottom of the reader column, below the player: it never covers the
            playback controls or the article; expanded, it scrolls within 75% of the screen. */}
        <section aria-label="我的记录" style={{ flexShrink: 0, maxHeight: sheetOpen ? '75dvh' : undefined, display: 'flex', flexDirection: 'column', borderRadius: '16px 16px 0 0', background: 'var(--bg-1)', borderTop: '1px solid var(--border-glow)' }}>
          <button type="button" aria-expanded={sheetOpen} onClick={() => setSheetOpen(o => !o)} style={{ ...tool, justifyContent: 'space-between', width: '100%', minHeight: 52, padding: '0 16px', fontWeight: 700, fontSize: 14 }}>
            <span>我的记录</span><span style={{ fontWeight: 400, fontSize: 12.5, color: 'var(--primary)' }}>{sheetOpen ? '收起' : '展开'}</span>
          </button>
          {/* Kept mounted while collapsed so an unsaved note draft survives. */}
          <div hidden={!sheetOpen} style={{ overflowY: 'auto', padding: '4px 16px 24px', display: sheetOpen ? 'grid' : 'none', gap: 20 }}>{record}</div>
        </section>
      </div>
    );
  }

  return (
    <div style={{ ...S.readerPane, minWidth: 0 }}>
      <header style={bar}>
        {onToggleList && <button type="button" aria-label="显示或隐藏文章列表" aria-pressed={!!listOpen} onClick={() => onToggleList(!listOpen)} style={toggle(listOpen)}><PanelIcon side="left" /></button>}
        <button type="button" aria-label="关闭文章" style={tool} onClick={onClose}><I.Back /></button>
        <div style={{ flexGrow: 1 }} />
        <button type="button" onClick={() => onToggleRead(article)} style={{ ...tool, color: article.read_at ? 'var(--text-muted)' : 'var(--primary)' }}>{article.read_at ? '标为未读' : '✓ 标为已读'}</button>
        <button type="button" onClick={() => onToggleStar(article)} title={article.starred_at ? '取消收藏' : '收藏'} aria-label={article.starred_at ? '取消收藏' : '收藏'} style={{ ...tool, color: article.starred_at ? 'var(--yellow)' : 'var(--text)' }}><I.Star filled={!!article.starred_at} /></button>
        <button type="button" onClick={() => onArchive(article)} title="归档 — 从目录移除" style={tool}><I.Archive /> 归档</button>
        <button type="button" onClick={() => !translating && onTranslate(article)} disabled={translating} title="翻译为双语版本" style={{ ...tool, opacity: translating ? 0.5 : 1 }}><I.Translate /> {translating ? '翻译中…' : '翻译'}</button>
        <button type="button" onClick={onTtsToggle} disabled={!content} title={ttsState === 'idle' ? '朗读文章' : ttsState === 'playing' ? '暂停朗读' : '继续朗读'} style={{ ...tool, color: ttsState !== 'idle' ? 'var(--primary)' : 'var(--text)' }}>
          {ttsState === 'playing' ? <><I.Pause /> 暂停</> : ttsState === 'paused' ? <><I.PlayFill /> 继续</> : <><I.Speaker /> 朗读</>}
        </button>
        {ttsState !== 'idle' && <button type="button" style={tool} onClick={onTtsStop} title="停止朗读" aria-label="停止朗读"><I.Stop /></button>}
        {article.url && <a href={article.url} target="_blank" rel="noopener noreferrer" aria-label="在浏览器打开原文" style={{ ...tool, textDecoration: 'none' }}><I.Ext /></a>}
        <span aria-hidden="true" style={{ width: 1, height: 24, background: 'var(--border-glow)', margin: '0 4px' }} />
        <button type="button" onClick={focus} aria-label="专注阅读：隐藏两侧" style={{ ...tool, border: '1px solid var(--border-glow)' }}>专注</button>
        <button type="button" aria-label="显示或隐藏我的记录" aria-pressed={sidebarOpen} onClick={() => showSidebar(!sidebarOpen)} style={toggle(sidebarOpen)}><PanelIcon side="right" /></button>
      </header>
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <main style={{ flex: '1 1 480px', minWidth: 0, display: 'flex', justifyContent: 'center' }}>
          <article style={{ width: '100%', maxWidth: 720, boxSizing: 'border-box', padding: '32px 36px 64px' }}>{articleBody}</article>
        </main>
        {/* Kept mounted while hidden so an unsaved note draft survives. */}
        {(
          <aside aria-label="我的记录" hidden={!sidebarOpen} style={{ display: sidebarOpen ? 'grid' : 'none', flex: '0 1 348px', minWidth: 280, boxSizing: 'border-box', position: 'sticky', top: 0, maxHeight: '100%', overflowY: 'auto', padding: '16px 16px 48px', borderLeft: '1px solid var(--border)', background: 'var(--bg-1)', gap: 22, alignContent: 'start' }}>
            <h2 style={{ fontSize: 14, margin: 0 }}>我的记录</h2>
            {record}
          </aside>
        )}
      </div>
      {tts}
    </div>
  );
}

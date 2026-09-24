'use client';
import { useEffect, useRef } from 'react';
import { ytId, fl, ago } from './helpers';
import { I } from './icons';
import { S } from './styles';
import ReaderDocument from './reader/ReaderDocument';
import DigestCard from './DigestCard';
import BrainResult from './BrainResult';
import MachineAnalysis from './MachineAnalysis';
import TtsPlayerBar from './TtsPlayerBar';
import WorkspaceAssign from './WorkspaceAssign';

// ── Reading Panel (shared between desktop right-pane and mobile full-screen) ──
export default function ReadingPanel({ article, content, loading, machineOriginal, machineSource, machineAccount, onClose, onToggleRead, onArchive, onToggleStar, onTranslate, translating, translation, translationStatus, contentVersion, onContentVersion, digest, digestReader, onTtsToggle, onTtsStop, ttsState, ttsProps, isMobile }) {
  const readTimerRef = useRef(null);
  const vid = ytId(article.url);
  const folder = article.obsidian_path?.split('/')[0] || '00-inbox';

  // Auto-mark-read after 30s
  useEffect(() => {
    if (!article.read_at) {
      readTimerRef.current = setTimeout(() => onToggleRead(article, true), 30000);
    }
    return () => { if (readTimerRef.current) clearTimeout(readTimerRef.current); };
  }, [article, onToggleRead]);

  return (
    <div style={isMobile ? S.mobileReader : { ...S.readerPane, minWidth: 0 }}>
      {!isMobile && <button type="button" aria-label="关闭文章" style={S.backBtn} onClick={onClose}><I.Back /></button>}
      {/* Top bar */}
      {isMobile && (
        <div style={S.mobileTopBar}>
          <button aria-label="关闭文章" style={S.backBtn} onClick={onClose}><I.Back /></button>
          <span style={S.mobileTopTitle}>{fl(folder)}</span>
          <button title={article.starred_at ? '取消收藏' : '收藏'} style={{ ...S.readToggle, color: article.starred_at ? 'var(--yellow)' : 'rgba(232,230,225,0.2)' }} onClick={() => onToggleStar(article)}>
            <I.Star filled={!!article.starred_at} />
          </button>
          <button aria-label="归档" style={{ ...S.readToggle, color: 'rgba(232,230,225,0.3)' }} onClick={() => onArchive(article)}>
            <I.Archive />
          </button>
          <button
            style={{ ...S.readToggle, color: translating ? 'var(--accent)' : 'rgba(232,230,225,0.3)', opacity: translating ? 0.6 : 1 }}
            aria-label="翻译为双语版本"
            onClick={() => !translating && onTranslate(article)}
            disabled={translating}
          >
            <I.Translate /> {translating ? '…' : ''}
          </button>
          <button
            style={{ ...S.readToggle, color: ttsState !== 'idle' ? 'var(--primary)' : 'rgba(232,230,225,0.3)', opacity: ttsState === 'loading' ? 0.5 : 1 }}
            onClick={onTtsToggle}
            disabled={ttsState === 'loading' || !content}
          >
            {ttsState === 'playing' ? <I.Pause /> : ttsState === 'paused' ? <I.PlayFill /> : <I.Speaker />}
          </button>
          <button
            style={{ ...S.readToggle, color: article.read_at ? 'var(--primary)' : 'rgba(232,230,225,0.4)' }}
            onClick={() => onToggleRead(article)}
          >
            {article.read_at ? <I.Check /> : <I.Circle />}
            <span>{article.read_at ? '已读' : '未读'}</span>
          </button>
        </div>
      )}

      <div style={isMobile ? S.mobileScroll : S.readerScroll}>
        {/* Title */}
        <h1 style={S.readerTitle}>{article.title || '无标题'}</h1>

        {/* Source info: author + account */}
        {(article.source_name || article.author) && (
          <div style={S.sourceInfo}>
            {article.source_name && <span style={S.sourceName}>{article.source_name}</span>}
            {article.author && <span style={S.sourceAuthor}>{article.source_name ? ' · ' : ''}{article.author}</span>}
          </div>
        )}

        {/* Meta */}
        <div style={S.readerMeta}>
          <span style={S.rMetaFolder}>{fl(folder)}</span>
          <span style={S.rMetaTime}>{ago(article.created_at)}</span>
          {article.channel && <span style={S.rMetaChannel}>{article.channel}</span>}
          {article.url && (
            <a href={article.url} target="_blank" rel="noopener noreferrer" style={S.rMetaLink}>
              <I.Ext /> 原文链接
            </a>
          )}
        </div>

        {/* Tags */}
        {article.tags?.length > 0 && (
          <div style={S.rTags}>
            {article.tags.map(t => <span key={t} style={S.rTag}>{t}</span>)}
          </div>
        )}

        {/* Share to a workspace (M4 enterprise-view) */}
        <WorkspaceAssign article={article} />

        {digestReader && <section aria-label="版本摘要" style={S.digestCard}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
            {!digestReader.artifact && <button style={{ ...S.digestBtn, minHeight: 44, opacity: digestReader.busy || !digestReader.enabled ? 0.5 : 1 }} disabled={digestReader.busy || !digestReader.enabled} onClick={digestReader.generate}>生成当前版本摘要</button>}
            <button style={{ ...S.digestBtn, minHeight: 44, opacity: digestReader.busy ? 0.5 : 1 }} disabled={digestReader.busy} onClick={digestReader.reload}>重新加载摘要</button>
          </div>
          <p role="status">{digestReader.busy ? '正在读取摘要…' : digestReader.message || (digestReader.artifact ? '当前版本 · 基于已保存正文' : '摘要不可用')}{!digestReader.enabled && !digestReader.artifact && !digestReader.busy ? ' · 生成尚未启用' : ''}</p>
          {digestReader.artifact && <DigestCard digest={digestReader.artifact.digest} versioned />}
        </section>}
        {process.env.NEXT_PUBLIC_BRAIN_MACHINE_ENABLED === 'on' && <MachineAnalysis key={article.id} savedId={article.id} originalBody={machineOriginal} sourcePins={machineSource} accountKey={machineAccount} />}
        {process.env.NEXT_PUBLIC_PA_READER_BRIDGE_ENABLED === 'on' && <BrainResult key={article.id} article={article} />}

        {/* AI 摘要 — digest (structured) or legacy summary (plain text) */}
        {digest ? (
          <DigestCard digest={digest} />
        ) : article.summary ? (
          <div style={S.digestCard}>
            <div style={S.digestHeader}>
              <I.Sparkle /> <span>AI 摘要</span>
            </div>
            <p style={{ ...S.digestOneLiner, fontWeight: 400 }}>{article.summary}</p>
          </div>
        ) : null}

        {/* YouTube embed */}
        {vid && (
          <div style={S.ytWrap}>
            <iframe
              src={`https://www.youtube.com/embed/${vid}?rel=0`}
              style={S.ytFrame}
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
              title="YouTube"
            />
          </div>
        )}

        {translation && (
          <div role="group" aria-label="阅读版本" data-source-revision={translation.revision_id} style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
            <button style={{ ...S.translateBtn, opacity: contentVersion === 'original' ? 1 : 0.6 }} aria-pressed={contentVersion === 'original'} onClick={() => onContentVersion('original')}>原文</button>
            <button style={{ ...S.translateBtn, opacity: contentVersion === 'translation' ? 1 : 0.6 }} aria-pressed={contentVersion === 'translation'} onClick={() => onContentVersion('translation')}>双语译文</button>
          </div>
        )}

        {(translationStatus === 'stale' || translationStatus === 'unavailable') &&
          <p role="status" style={{ opacity: 0.65, fontSize: 12 }}>译文暂不可用，请重新加载后重试。</p>}
        {/* Full content */}
        {loading ? (
          <div style={S.contentLoading}>加载全文...</div>
        ) : content ? (
          <div style={S.contentBody}>
            <ReaderDocument text={content} source={article.url} vaultImages />
          </div>
        ) : (
          <div style={S.noContent}>
            <p style={S.noContentText}>
              {article.source_type === 'bookmark' ? '内容未能抓取（来源可能有反爬虫保护）' : '全文内容尚未存储'}
            </p>
            {article.url && (
              <a href={article.url} target="_blank" rel="noopener noreferrer" style={S.noContentLink}>
                在浏览器中打开原文阅读 →
              </a>
            )}
          </div>
        )}

        {/* Bottom actions (desktop) */}
        {!isMobile && (
          <div style={S.readerBottom}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                style={{ ...S.markReadBtn, background: article.read_at ? 'rgba(255,255,255,0.04)' : 'rgba(78,205,196,0.12)', color: article.read_at ? 'rgba(232,230,225,0.4)' : 'var(--primary)' }}
                onClick={() => onToggleRead(article)}
              >
                {article.read_at ? '标为未读' : '✓ 标为已读'}
              </button>
              <button
                style={{ ...S.starBtn, color: article.starred_at ? 'var(--yellow)' : 'rgba(232,230,225,0.3)' }}
                onClick={() => onToggleStar(article)}
                title={article.starred_at ? '取消收藏' : '收藏'}
              >
                <I.Star filled={!!article.starred_at} /> {article.starred_at ? '已收藏' : '收藏'}
              </button>
              <button
                style={{ ...S.archiveBtn }}
                onClick={() => onArchive(article)}
                title="归档 — 从目录移除"
              >
                <I.Archive /> 归档
              </button>
              <button
                style={{ ...S.translateBtn, opacity: translating ? 0.5 : 1 }}
                onClick={() => !translating && onTranslate(article)}
                disabled={translating}
                title="翻译为双语版本"
              >
                <I.Translate /> {translating ? '翻译中…' : '翻译'}
              </button>
              <button
                style={{
                  ...S.ttsBtn,
                  ...(ttsState !== 'idle' ? { background: 'rgba(78,205,196,0.18)', borderColor: 'rgba(78,205,196,0.4)', color: 'var(--primary)' } : {}),
                }}
                onClick={onTtsToggle}
                disabled={!content}
                title={ttsState === 'idle' ? '朗读文章' : ttsState === 'playing' ? '暂停朗读' : '继续朗读'}
              >
                {ttsState === 'playing' ? <><I.Pause /> 暂停</> :
                 ttsState === 'paused' ? <><I.PlayFill /> 继续</> :
                 <><I.Speaker /> 朗读</>}
              </button>
              {ttsState !== 'idle' && (
                <button style={S.ttsStopBtn} onClick={onTtsStop} title="停止朗读">
                  <I.Stop />
                </button>
              )}
            </div>
            {article.url && (
              <a href={article.url} target="_blank" rel="noopener noreferrer" style={S.openOriginal}>
                <I.Ext /> 在浏览器打开原文
              </a>
            )}
          </div>
        )}
      </div>

      {/* Floating TTS Player Bar */}
      {ttsState !== 'idle' && ttsProps && (
        <TtsPlayerBar
          ttsState={ttsState}
          progress={ttsProps.progress}
          speed={ttsProps.speed}
          voice={ttsProps.voice}
          onToggle={onTtsToggle}
          onStop={onTtsStop}
          onSeek={ttsProps.seekTo}
          onSkip={ttsProps.skipForward}
          onCycleSpeed={ttsProps.cycleSpeed}
          onChangeVoice={ttsProps.changeVoice}
        />
      )}
    </div>
  );
}

'use client';
// KnowledgeBriefing.jsx — Daily knowledge briefing card
// Morning: 7 smart-picked articles, ~2 min listen. Compact.
// Evening: all unread articles overview with details.

import { useState, useEffect, useCallback, useRef } from "react";

// TTS icons (inline SVG)
const SpeakerIcon = () => <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>;
const PauseIcon = () => <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>;
const StopIcon = () => <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/></svg>;

function ago(d) {
  const s = Math.floor((Date.now() - new Date(d)) / 1000);
  if (s < 3600) return `${Math.floor(s/60)}分钟前`;
  if (s < 86400) return `${Math.floor(s/3600)}小时前`;
  if (s < 604800) return `${Math.floor(s/86400)}天前`;
  return new Date(d).toLocaleDateString('zh-CN', { month:'short', day:'numeric' });
}

export default function KnowledgeBriefing({ mode = "evening", inboxToken }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState(null);
  const [dueReviews, setDueReviews] = useState([]);

  // TTS for briefing
  const [ttsState, setTtsState] = useState('idle'); // idle | playing | paused
  const [ttsIdx, setTtsIdx] = useState(-1); // which article is being read
  const playingRef = useRef(false);

  const composeBriefingText = useCallback((articles, estMin) => {
    // Build speech: "今日待读，共7篇。第1篇，标题。摘要段落。第2篇，..."
    const parts = [`今日待读，共${articles.length}篇，预计${estMin || '几'}分钟。`];
    articles.forEach((a, i) => {
      parts.push(`第${i + 1}篇，${a.title}。${a.brief ? a.brief : ''}`);
    });
    parts.push('以上就是今日待读，祝你早安。');
    return parts;
  }, []);

  const speakPart = useCallback((parts, idx) => {
    if (typeof window === 'undefined' || !window.speechSynthesis) return;
    if (idx >= parts.length || !playingRef.current) {
      setTtsState('idle');
      setTtsIdx(-1);
      playingRef.current = false;
      return;
    }
    window.speechSynthesis.cancel();
    setTtsIdx(idx <= 0 ? -1 : idx - 1); // -1 for intro, then article index (offset by 1 for intro)

    const utter = new SpeechSynthesisUtterance(parts[idx]);
    const cjk = (parts[idx].match(/[\u4e00-\u9fff]/g) || []).length;
    utter.lang = cjk / parts[idx].length > 0.15 ? 'zh-CN' : 'en-US';
    utter.rate = 1.1;
    utter.onend = () => { if (playingRef.current) speakPart(parts, idx + 1); };
    utter.onerror = (e) => { if (e.error !== 'canceled' && playingRef.current) speakPart(parts, idx + 1); };
    window.speechSynthesis.speak(utter);
    setTtsState('playing');
  }, []);

  const startTts = useCallback(() => {
    if (!data?.articles?.length) return;
    const parts = composeBriefingText(data.articles, data.estimatedMinutes);
    playingRef.current = true;
    speakPart(parts, 0);
  }, [data, composeBriefingText, speakPart]);

  const pauseTts = useCallback(() => {
    playingRef.current = false;
    if (typeof window !== 'undefined') window.speechSynthesis.pause();
    setTtsState('paused');
  }, []);

  const resumeTts = useCallback(() => {
    playingRef.current = true;
    if (typeof window !== 'undefined') window.speechSynthesis.resume();
    setTtsState('playing');
  }, []);

  const stopTts = useCallback(() => {
    playingRef.current = false;
    if (typeof window !== 'undefined') window.speechSynthesis.cancel();
    setTtsState('idle');
    setTtsIdx(-1);
  }, []);

  // Cleanup on unmount
  useEffect(() => () => stopTts(), [stopTts]);

  const load = async () => {
    if (!inboxToken) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/knowledge-briefing?mode=${mode}`, {
        headers: { Authorization: `Bearer ${inboxToken}` },
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || res.status);
      setData(json);
      try {
        const reviewResponse = await fetch('/api/review-queue?lane=knowledge&limit=3');
        if (reviewResponse.ok) {
          const reviewBody = await reviewResponse.json();
          setDueReviews((reviewBody.items || []).filter((item) => (item.priority || 0) >= 80).slice(0, 3));
        }
      } catch { /* briefing remains useful when review queue is unavailable */ }
      // Morning mode: auto-expand since it's compact
      if (mode === "morning" && json.articles?.length > 0) setExpanded(true);
    } catch (e) { setError(e.message); }
    finally { setLoading(false); }
  };

  useEffect(() => { load(); }, [mode, inboxToken]);

  const isMorning = mode === "morning";
  const accent = isMorning ? "rgba(93,175,184," : "rgba(124,111,224,";

  if (!inboxToken) return null;
  // Don't show if no data and not loading
  if (!loading && data && data.articles?.length === 0 && dueReviews.length === 0) return null;

  return (
    <div style={{ marginBottom: 16 }}>
      {/* Header */}
      <div
        data-knowledge-briefing-header
        style={{
          width: "100%", padding: "12px 16px", textAlign: "left", cursor: "pointer",
          background: `${accent}0.06)`, border: `1px solid ${accent}0.15)`, borderRadius: 12,
          ...(expanded ? { borderBottomLeftRadius: 0, borderBottomRightRadius: 0 } : {}),
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <button
            type="button"
            onClick={() => { if (!data && !loading) load(); setExpanded(!expanded); }}
            aria-expanded={expanded}
            aria-label={expanded ? "收起知识简报" : "展开知识简报"}
            style={{ flex: "1 1 180px", minWidth: 0, padding: 0, border: "none", background: "transparent", color: "inherit", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, textAlign: "left" }}
          >
            <span style={{ margin: 0, fontSize: 11, fontWeight: 600, color: `${accent}0.7)`, textTransform: "uppercase", letterSpacing: "0.05em" }}>
              {isMorning ? "📬 今日待读" : "📋 知识简报"}
            </span>
            <span style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
            {data && !loading && (
              <span style={{ fontSize: 11, color: `${accent}0.5)` }}>
                {isMorning
                  ? (data.selected || 0) + "/" + (data.total || 0) + " 篇 · ~" + (data.estimatedMinutes || '?') + "分钟"
                  : `${data.total || 0} 篇未读`}
              </span>
            )}
            {loading && <span style={{ fontSize: 10, color: "rgba(232,230,225,.3)" }}>加载中…</span>}
            <span style={{ fontSize: 10, color: "rgba(232,230,225,.3)", transform: expanded ? "rotate(180deg)" : "none", transition: "transform .2s" }}>▼</span>
            </span>
          </button>
          {isMorning && data?.articles?.length > 0 && (
            <button
              type="button"
              onClick={() => {
                if (ttsState === 'playing') pauseTts();
                else if (ttsState === 'paused') resumeTts();
                else startTts();
              }}
              aria-label={ttsState === 'playing' ? "暂停朗读" : ttsState === 'paused' ? "继续朗读" : "朗读知识简报"}
              style={{
                background: ttsState !== 'idle' ? `${accent}0.2)` : `${accent}0.12)`,
                border: `1px solid ${accent}0.25)`,
                borderRadius: 6, padding: "3px 10px", fontSize: 10, fontWeight: 500,
                color: `${accent}0.9)`, cursor: "pointer",
                display: "flex", alignItems: "center", gap: 4,
              }}
            >
              {ttsState === 'playing' ? <><PauseIcon /> 暂停</> :
               ttsState === 'paused' ? <><SpeakerIcon /> 继续</> :
               <><SpeakerIcon /> 朗读</>}
            </button>
          )}
          {ttsState !== 'idle' && (
            <button
              type="button"
              onClick={stopTts}
              aria-label="停止朗读"
              style={{
                background: "rgba(232,130,100,0.1)", border: "1px solid rgba(232,130,100,0.2)",
                borderRadius: 6, padding: "3px 6px", cursor: "pointer",
                display: "flex", alignItems: "center", color: "rgba(232,130,100,0.7)",
              }}
            >
              <StopIcon />
            </button>
          )}
        </div>

        {/* Collapsed: show top tags */}
        {!expanded && data?.topTags?.length > 0 && (
          <div style={{ display: "flex", gap: 4, marginTop: 6, flexWrap: "wrap" }}>
            {data.topTags.map(t => (
              <span key={t} style={{ fontSize: 9, padding: "1px 6px", borderRadius: 3, background: `${accent}0.1)`, color: `${accent}0.7)` }}>{t}</span>
            ))}
          </div>
        )}
      </div>

      {/* Expanded list */}
      {expanded && (
        <div style={{
          padding: "4px 0", background: `${accent}0.03)`,
          border: `1px solid ${accent}0.15)`, borderTop: "none",
          borderBottomLeftRadius: 12, borderBottomRightRadius: 12,
          maxHeight: isMorning ? 'none' : 400, overflowY: isMorning ? 'visible' : 'auto',
        }}>
          {dueReviews.length > 0 && (
            <div style={{ padding: "9px 16px", borderBottom: "1px solid rgba(255,255,255,.05)" }}>
              {dueReviews.map((item) => <a key={item.id} href="/review?lane=knowledge" style={{ display: "block", color: "rgba(232,230,225,.7)", fontSize: 11, padding: "3px 0", textDecoration: "none" }}>{item.reason}</a>)}
            </div>
          )}
          {error && (
            <p style={{ margin: 0, padding: "10px 16px", fontSize: 12, color: "rgba(232,130,100,.7)" }}>{error}</p>
          )}

          {data?.articles?.map((a, i) => (
            <div key={a.id} style={{
              padding: isMorning ? "6px 16px" : "10px 16px",
              borderBottom: i < data.articles.length - 1 ? "1px solid rgba(255,255,255,.03)" : "none",
            }}>
              {/* Morning: compact — number + title + one-liner on one visual block */}
              {isMorning ? (
                <div style={{ display: "flex", gap: 8, alignItems: "baseline", ...(ttsIdx === i ? { background: `${accent}0.08)`, margin: "-4px -8px", padding: "4px 8px", borderRadius: 6 } : {}) }}>
                  <span style={{ fontSize: 10, color: ttsIdx === i ? `${accent}0.8)` : `${accent}0.4)`, fontWeight: 600, flexShrink: 0 }}>{i + 1}.</span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ fontSize: 12, fontWeight: 500, color: "#e8e6e1", lineHeight: 1.5, overflowWrap: "anywhere" }}>
                      {a.title}
                    </span>
                    {a.brief && (
                      <p style={{ margin: "2px 0 0", fontSize: 11, color: "rgba(232,230,225,.4)", lineHeight: 1.5 }}>
                        {a.brief}
                      </p>
                    )}
                  </div>
                </div>
              ) : (
                <>
                  {/* Evening: detailed */}
                  <a href="/knowledge" style={{ fontSize: 12, fontWeight: 600, color: "#e8e6e1", textDecoration: "none", lineHeight: 1.5, display: "block" }}>
                    {a.title}
                  </a>
                  {a.brief && (
                    <p style={{ margin: "3px 0 0", fontSize: 11, color: "rgba(232,230,225,.45)", lineHeight: 1.5 }}>{a.brief}</p>
                  )}
                  <div style={{ display: "flex", gap: 6, marginTop: 4, flexWrap: "wrap", alignItems: "center" }}>
                    {a.source && <span style={{ fontSize: 9, color: `${accent}0.6)` }}>{a.source}</span>}
                    <span style={{ fontSize: 9, color: "rgba(232,230,225,.2)" }}>{ago(a.created)}</span>
                    {a.tags?.map(t => (
                      <span key={t} style={{ fontSize: 8, padding: "0 4px", borderRadius: 2, background: "rgba(78,205,196,.08)", color: "rgba(78,205,196,.6)" }}>{t}</span>
                    ))}
                  </div>
                </>
              )}
            </div>
          ))}

          {/* Footer */}
          {data?.total > (data?.selected || 0) && (
            <a href="/knowledge" style={{ display: "block", padding: "8px 16px", fontSize: 11, color: `${accent}0.6)`, textDecoration: "none", textAlign: "center" }}>
              {isMorning ? `还有 ${data.total - data.selected} 篇未读 →` : "前往知识库 →"}
            </a>
          )}
        </div>
      )}
    </div>
  );
}

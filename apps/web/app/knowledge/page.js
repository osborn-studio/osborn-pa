'use client';
import { useState, useEffect, useCallback, useRef } from 'react';
import knowledgeRepo from '../../lib/local/repos/knowledge';
import outbox from '../../lib/local/outbox';
import { loadAllArticles } from '../../lib/knowledge-load-all';

const TOKEN = process.env.NEXT_PUBLIC_INBOX_TOKEN;
const hdrs = TOKEN ? { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` } : {};

// ── YouTube ──
function ytId(url) {
  if (!url) return null;
  const m = url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([a-zA-Z0-9_-]{11})/);
  return m ? m[1] : null;
}

// ── Markdown → HTML (enhanced for article formatting) ──
function md2html(text) {
  if (!text) return '';
  return text
    // Code blocks — horizontal scroll within block, never overflow page
    .replace(/```([\s\S]*?)```/g, (_, c) => {
      let code = c.replace(/^[a-z]*\n/, '').replace(/</g,'&lt;');
      // Fix non-breaking spaces → regular spaces
      code = code.replace(/\u00a0/g, ' ');
      // Fix: if box-drawing chars all on one line, insert line breaks
      if (code.indexOf('\n') === -1 && code.length > 80) {
        // Insert \n before each box-drawing char that follows non-box text
        code = code.replace(/([\u2502\u2514\u251c\u2500\u2534\u252c\u2524\u251d])/g, '\n$1').replace(/^\n/, '');
      }
      return `<pre style="background:rgba(255,255,255,0.04);padding:14px;border-radius:8px;overflow-x:auto;font-size:12px;line-height:1.6;margin:16px 0;border:1px solid rgba(255,255,255,0.06);white-space:pre-wrap;word-wrap:break-word;max-width:100%;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace">${code}</pre>`;
    })
    // Inline code
    .replace(/`([^`]+)`/g, '<code style="background:rgba(255,255,255,0.06);padding:2px 6px;border-radius:4px;font-size:12px">$1</code>')
    // Headings
    .replace(/^#### (.+)$/gm, '<h5 style="margin:18px 0 8px;font-size:13px;color:var(--text);font-weight:600">$1</h5>')
    .replace(/^### (.+)$/gm, '<h4 style="margin:22px 0 8px;font-size:14px;color:var(--text);font-weight:600">$1</h4>')
    .replace(/^## (.+)$/gm, '<h3 style="margin:28px 0 10px;font-size:16px;color:var(--text);font-weight:700;border-bottom:1px solid rgba(255,255,255,0.06);padding-bottom:6px">$1</h3>')
    .replace(/^# (.+)$/gm, '<h2 style="margin:32px 0 12px;font-size:19px;color:var(--text);font-weight:700">$1</h2>')
    // Horizontal rule
    .replace(/^---$/gm, '<hr style="border:none;border-top:1px solid rgba(255,255,255,0.08);margin:24px 0"/>')
    // Blockquote
    .replace(/^> (.+)$/gm, '<blockquote style="border-left:3px solid rgba(78,205,196,0.4);margin:12px 0;padding:8px 14px;color:rgba(232,230,225,0.6);font-style:italic">$1</blockquote>')
    // Images — rewrite _attachments/ paths to proxy API, keep external URLs as-is
    .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, alt, src) => {
      const imgSrc = src.startsWith('_attachments/') ? `/api/vault-image?path=${encodeURIComponent(src)}` : src;
      return `<img src="${imgSrc}" alt="${alt}" style="max-width:100%;border-radius:8px;margin:8px 0;display:block;box-shadow:0 2px 8px rgba(0,0,0,0.3)" loading="lazy" onerror="this.style.display='none'"/>`;
    })
    // Links
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener" style="color:var(--primary);text-decoration:underline">$1</a>')
    // Bold + italic
    .replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    // Ordered list
    .replace(/^\d+\. (.+)$/gm, '<li style="margin:4px 0;margin-left:20px;list-style:decimal;line-height:1.7">$1</li>')
    // Unordered list
    .replace(/^[*-] (.+)$/gm, '<li style="margin:4px 0;margin-left:20px;list-style:disc;line-height:1.7">$1</li>')
    // Table (basic: | col | col |) — wrap in scrollable div
    .replace(/^\|(.+)\|$/gm, (match) => {
      if (match.match(/^\|\s*---/)) return '';
      const cells = match.split('|').filter(c => c.trim());
      return '<div style="overflow-x:auto;max-width:100%"><table style="border-collapse:collapse;width:100%"><tr>' + cells.map(c => `<td style="padding:6px 10px;border-bottom:1px solid rgba(255,255,255,0.06);white-space:nowrap">${c.trim()}</td>`).join('') + '</tr></table></div>';
    })
    // Paragraphs
    .replace(/\n\n+/g, '</p><p style="margin:12px 0;line-height:1.85">')
    .replace(/\n/g, '<br/>');
}

// ── Helpers ──
const FOLDERS = { '00-inbox':'收件箱','01-goals':'目标','02-diary':'日记','03-projects':'项目','04-people':'人脉','05-knowledge':'知识库','06-habits':'习惯' };
function fl(f) { return FOLDERS[f] || f; }
function ago(d) {
  const s = Math.floor((Date.now() - new Date(d)) / 1000);
  if (s < 60) return '刚刚'; if (s < 3600) return `${Math.floor(s/60)}分钟前`;
  if (s < 86400) return `${Math.floor(s/3600)}小时前`; if (s < 604800) return `${Math.floor(s/86400)}天前`;
  return new Date(d).toLocaleDateString('zh-CN', { month:'short', day:'numeric' });
}

// ── Icons ──
const I = {
  Book: (p) => <svg {...{width:18,height:18,viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",strokeWidth:2,strokeLinecap:"round",strokeLinejoin:"round",...p}}><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>,
  Archive: () => <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><polyline points="21 8 21 21 3 21 3 8"/><rect x="1" y="3" width="22" height="5" rx="1"/><line x1="10" y1="12" x2="14" y2="12"/></svg>,
  Star: ({filled}) => <svg width="14" height="14" viewBox="0 0 24 24" fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>,
  Search: () => <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>,
  Check: () => <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><polyline points="20 6 9 17 4 12"/></svg>,
  Circle: () => <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/></svg>,
  Ext: () => <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>,
  Left: () => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><polyline points="15 18 9 12 15 6"/></svg>,
  Right: () => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><polyline points="9 18 15 12 9 6"/></svg>,
  // 2026-05-16 — chevrons-left / chevrons-right for First / Last page buttons
  // (design doc 25). Lucide convention: two stacked single chevrons in the same direction.
  First: () => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="11 17 6 12 11 7"/><polyline points="18 17 13 12 18 7"/></svg>,
  Last:  () => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="13 17 18 12 13 7"/><polyline points="6 17 11 12 6 7"/></svg>,
  Home: () => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>,
  // 2026-05-16 — "全部载入" download arrow (design doc 28).
  Download: () => <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>,
  Play: () => <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21"/></svg>,
  Back: () => <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><polyline points="19 12 5 12"/><polyline points="12 19 5 12 12 5"/></svg>,
  Sparkle: () => <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" opacity="0.7"><path d="M12 2l2.4 7.2L22 12l-7.6 2.8L12 22l-2.4-7.2L2 12l7.6-2.8z"/></svg>,
  Translate: () => <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 8l6 6"/><path d="M4 14l6-6 2-3"/><path d="M2 5h12"/><path d="M7 2h1"/><path d="M22 22l-5-10-5 10"/><path d="M14 18h6"/></svg>,
  Speaker: () => <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>,
  Pause: () => <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>,
  PlayFill: () => <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="none"><polygon points="6 3 20 12 6 21 6 3"/></svg>,
  Stop: () => <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/></svg>,
  Forward: () => <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="none"><polygon points="3 5 11 12 3 19 3 5"/><polygon points="13 5 21 12 13 19 13 5"/></svg>,
  Digest: () => <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>,
};

// ── TTS: MiniMax API + Audio element playback with voice selection ──
function cleanTextForSpeech(text) {
  if (!text) return '';
  return text
    .replace(/<[^>]+>/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/`[^`]+`/g, '')
    .replace(/#{1,6}\s*/g, '')
    .replace(/[*_~]+/g, '')
    .replace(/^\s*[-*]\s/gm, '')
    .replace(/^\s*\d+\.\s/gm, '')
    .replace(/\|[^\n]+\|/g, '')
    .replace(/---+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Split text into chunks of ~2500 chars at sentence boundaries for API calls
function splitChunks(text, maxLen = 2500) {
  const chunks = [];
  let remaining = text;
  while (remaining.length > 0) {
    if (remaining.length <= maxLen) { chunks.push(remaining); break; }
    // Find last sentence break before maxLen
    let cut = remaining.lastIndexOf('。', maxLen);
    if (cut < maxLen * 0.3) cut = remaining.lastIndexOf('. ', maxLen);
    if (cut < maxLen * 0.3) cut = remaining.lastIndexOf('！', maxLen);
    if (cut < maxLen * 0.3) cut = remaining.lastIndexOf('？', maxLen);
    if (cut < maxLen * 0.3) cut = maxLen; // fallback
    else cut += 1; // include the punctuation
    chunks.push(remaining.slice(0, cut));
    remaining = remaining.slice(cut).trim();
  }
  return chunks;
}

const SPEED_OPTIONS = [1, 1.5, 2];

const TTS_VOICES = [
  { id: 'female-tianmei', name: '温柔女声', lang: 'zh' },
  { id: 'female-shaonv', name: '少女音', lang: 'zh' },
  { id: 'female-yujie', name: '御姐音', lang: 'zh' },
  { id: 'female-chengshu', name: '成熟女声', lang: 'zh' },
  { id: 'male-qn-jingying', name: '精英男声', lang: 'zh' },
  { id: 'male-qn-qingse', name: '清澈男声', lang: 'zh' },
  { id: 'male-qn-daxuesheng', name: '青年男声', lang: 'zh' },
  { id: 'presenter_male', name: '播音男声', lang: 'zh' },
  { id: 'presenter_female', name: '播音女声', lang: 'zh' },
];

function getSavedVoice() {
  if (typeof window === 'undefined') return TTS_VOICES[0].id;
  return localStorage.getItem('tts-voice') || TTS_VOICES[0].id;
}

function useTts() {
  const [ttsState, setTtsState] = useState('idle'); // idle | loading | playing | paused
  const [progress, setProgress] = useState(0); // 0-1
  const [duration, setDuration] = useState(0); // total seconds
  const [currentTime, setCurrentTime] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [voice, setVoice] = useState(() => getSavedVoice());
  const audioRef = useRef(null);
  const chunksRef = useRef([]);
  const chunkIdxRef = useRef(0);
  const abortRef = useRef(null);
  const speedRef = useRef(1);
  const voiceRef = useRef(voice);

  // Fetch audio for a chunk from MiniMax API
  const fetchAudio = useCallback(async (text, voiceId, spd, signal) => {
    const res = await fetch('/api/knowledge-tts', {
      method: 'POST',
      headers: { ...hdrs, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, voice: voiceId, speed: spd }),
      signal,
    });
    if (!res.ok) throw new Error('TTS API error');
    return await res.blob();
  }, []);

  const playChunk = useCallback(async (idx) => {
    const chunks = chunksRef.current;
    if (idx >= chunks.length) {
      setTtsState('idle');
      setProgress(0);
      setCurrentTime(0);
      setDuration(0);
      return;
    }

    chunkIdxRef.current = idx;
    setTtsState('loading');

    try {
      const ac = new AbortController();
      abortRef.current = ac;
      const blob = await fetchAudio(chunks[idx], voiceRef.current, speedRef.current, ac.signal);
      const url = URL.createObjectURL(blob);

      // Clean up previous
      if (audioRef.current) {
        audioRef.current.pause();
        if (audioRef.current._blobUrl) URL.revokeObjectURL(audioRef.current._blobUrl);
      }

      const audio = new Audio(url);
      audio._blobUrl = url;
      audio.playbackRate = 1; // speed is already baked into the API response
      audioRef.current = audio;

      audio.onloadedmetadata = () => {
        // Calculate total duration across all chunks (estimate)
        const chunkDur = audio.duration;
        const totalEstimate = chunkDur * chunks.length; // rough estimate
        setDuration(totalEstimate);
      };

      audio.ontimeupdate = () => {
        const ci = chunkIdxRef.current;
        const chunkProgress = chunks.length > 0 ? (ci + (audio.currentTime / (audio.duration || 1))) / chunks.length : 0;
        setProgress(Math.min(1, chunkProgress));
        setCurrentTime(audio.currentTime + ci * (audio.duration || 0));
      };

      audio.onended = () => {
        URL.revokeObjectURL(url);
        playChunk(idx + 1);
      };

      audio.onerror = () => {
        URL.revokeObjectURL(url);
        setTtsState('idle');
      };

      await audio.play();
      setTtsState('playing');
    } catch (e) {
      if (e.name !== 'AbortError') {
        console.error('[TTS] playChunk error:', e);
        setTtsState('idle');
      }
    }
  }, [fetchAudio]);

  const startTts = useCallback((textContent) => {
    const clean = cleanTextForSpeech(textContent);
    if (!clean) return;
    const chunks = splitChunks(clean);
    chunksRef.current = chunks;
    chunkIdxRef.current = 0;
    playChunk(0);
  }, [playChunk]);

  const pauseTts = useCallback(() => {
    if (audioRef.current) audioRef.current.pause();
    setTtsState('paused');
  }, []);

  const resumeTts = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.play();
      setTtsState('playing');
    }
  }, []);

  const stopTts = useCallback(() => {
    if (abortRef.current) abortRef.current.abort();
    if (audioRef.current) {
      audioRef.current.pause();
      if (audioRef.current._blobUrl) URL.revokeObjectURL(audioRef.current._blobUrl);
      audioRef.current = null;
    }
    chunksRef.current = [];
    setTtsState('idle');
    setProgress(0);
    setCurrentTime(0);
    setDuration(0);
  }, []);

  const seekTo = useCallback((pct) => {
    // pct is 0-1, map to chunk index
    const chunks = chunksRef.current;
    if (!chunks.length) return;
    const targetChunk = Math.floor(pct * chunks.length);
    const clamped = Math.max(0, Math.min(targetChunk, chunks.length - 1));
    if (clamped === chunkIdxRef.current && audioRef.current) {
      // Seek within current chunk
      const withinPct = (pct * chunks.length) - clamped;
      audioRef.current.currentTime = withinPct * (audioRef.current.duration || 0);
    } else {
      playChunk(clamped);
    }
  }, [playChunk]);

  const skipForward = useCallback(() => {
    // Skip to next chunk
    const next = Math.min(chunkIdxRef.current + 1, chunksRef.current.length - 1);
    playChunk(next);
  }, [playChunk]);

  const cycleSpeed = useCallback(() => {
    setSpeed(prev => {
      const nextIdx = (SPEED_OPTIONS.indexOf(prev) + 1) % SPEED_OPTIONS.length;
      const next = SPEED_OPTIONS[nextIdx];
      speedRef.current = next;
      // Re-fetch current chunk at new speed
      if (audioRef.current && chunksRef.current.length > 0) {
        playChunk(chunkIdxRef.current);
      }
      return next;
    });
  }, [playChunk]);

  const changeVoice = useCallback((newVoice) => {
    setVoice(newVoice);
    voiceRef.current = newVoice;
    if (typeof window !== 'undefined') localStorage.setItem('tts-voice', newVoice);
    // If currently playing, re-fetch current chunk with new voice
    if (chunksRef.current.length > 0 && (audioRef.current || ttsState !== 'idle')) {
      playChunk(chunkIdxRef.current);
    }
  }, [playChunk, ttsState]);

  useEffect(() => () => stopTts(), [stopTts]);

  return { ttsState, progress, duration, currentTime, speed, voice, startTts, pauseTts, resumeTts, stopTts, seekTo, skipForward, cycleSpeed, changeVoice };
}

// ── TTS Player Bar (floating, shows when playing/paused/loading) ──
function TtsPlayerBar({ ttsState, progress, speed, voice, onToggle, onStop, onSeek, onSkip, onCycleSpeed, onChangeVoice }) {
  const barRef = useRef(null);
  const [voiceOpen, setVoiceOpen] = useState(false);

  const handleBarClick = (e) => {
    const rect = barRef.current.getBoundingClientRect();
    const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onSeek(pct);
  };

  const currentVoiceName = TTS_VOICES.find(v => v.id === voice)?.name || '默认';

  return (
    <div style={S.ttsPlayer}>
      {/* Progress bar */}
      <div ref={barRef} style={S.ttsProgressTrack} onClick={handleBarClick}>
        <div style={{ position: 'absolute', top: 12, left: 0, right: 0, height: 3, background: 'rgba(255,255,255,0.08)', borderRadius: 2 }} />
        <div style={{ ...S.ttsProgressFill, width: `${progress * 100}%` }} />
        <div style={{ ...S.ttsProgressThumb, left: `${progress * 100}%` }} />
      </div>
      {/* Controls row */}
      <div style={S.ttsControls}>
        {/* Voice picker */}
        <div style={{ position: 'relative' }}>
          <button style={S.ttsVoiceBtn} onClick={() => setVoiceOpen(!voiceOpen)} title="切换音色">
            <I.Speaker /> <span style={{ maxWidth: 56, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{currentVoiceName}</span>
          </button>
          {voiceOpen && (
            <div style={S.voiceDropdown}>
              {TTS_VOICES.map(v => (
                <button
                  key={v.id}
                  style={{ ...S.voiceOption, ...(v.id === voice ? { background: 'rgba(78,205,196,0.15)', color: 'var(--primary)' } : {}) }}
                  onClick={() => { onChangeVoice(v.id); setVoiceOpen(false); }}
                >
                  {v.name}
                </button>
              ))}
            </div>
          )}
        </div>
        <div style={S.ttsControlBtns}>
          <button style={S.ttsCtrl} onClick={onToggle} title={ttsState === 'playing' ? '暂停' : '继续'} disabled={ttsState === 'loading'}>
            {ttsState === 'loading' ? <span style={{ fontSize: 11, opacity: 0.5 }}>...</span> : ttsState === 'playing' ? <I.Pause /> : <I.PlayFill />}
          </button>
          <button style={S.ttsCtrl} onClick={onSkip} title="快进">
            <I.Forward />
          </button>
          <button style={S.ttsCtrl} onClick={onStop} title="停止">
            <I.Stop />
          </button>
        </div>
        <button style={S.ttsSpeedBtn} onClick={onCycleSpeed}>
          {speed}x
        </button>
      </div>
    </div>
  );
}

// ── Digest Card (pre-reading overview) ──
function DigestCard({ digest }) {
  if (!digest) return null;
  const isZh = digest.lang === 'zh';
  const hasCn = !!digest.oneLinerCn; // bilingual English article
  return (
    <div style={S.digestCard}>
      <div style={S.digestHeader}>
        <I.Sparkle /> <span>AI 摘要</span>
        {digest.readMinutes && (
          <span style={S.digestMeta}>⏱ 约 {digest.readMinutes} 分钟 · {digest.charCount?.toLocaleString()} {isZh ? '字' : 'chars'}</span>
        )}
      </div>

      {/* One-liner: bilingual for English articles */}
      {hasCn && <p style={S.digestOneLiner}>{digest.oneLinerCn}</p>}
      <p style={{ ...S.digestOneLiner, ...(hasCn ? { fontSize: 12, fontWeight: 400, color: 'rgba(232,230,225,0.5)', marginTop: hasCn ? -8 : 0 } : {}) }}>{digest.oneLiner}</p>

      {/* Summary */}
      {(digest.summaryCn || digest.summary) && (
        <div style={S.digestSection}>
          <div style={S.digestSectionTitle}>内容摘要</div>
          <p style={{ margin: 0, fontSize: 13, lineHeight: 1.8, color: 'rgba(232,230,225,0.7)' }}>
            {hasCn ? digest.summaryCn : digest.summary}
          </p>
          {hasCn && digest.summary && (
            <p style={{ margin: '8px 0 0', fontSize: 12, lineHeight: 1.7, color: 'rgba(232,230,225,0.4)' }}>
              {digest.summary}
            </p>
          )}
        </div>
      )}

      {/* Key Points */}
      {(digest.keyPointsCn || digest.keyPoints)?.length > 0 && (
        <div style={S.digestSection}>
          <div style={S.digestSectionTitle}>核心观点</div>
          <ul style={S.digestList}>
            {(hasCn ? digest.keyPointsCn : digest.keyPoints).map((p, i) => (
              <li key={i} style={S.digestListItem}>
                {p}
                {hasCn && digest.keyPoints?.[i] && (
                  <span style={{ display: 'block', fontSize: 10, color: 'rgba(232,230,225,0.35)', marginTop: 1 }}>{digest.keyPoints[i]}</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Outline */}
      {(digest.outlineCn || digest.outline)?.length > 0 && (
        <div style={S.digestSection}>
          <div style={S.digestSectionTitle}>文章脉络</div>
          <div style={S.digestOutline}>
            {(hasCn ? digest.outlineCn : digest.outline).map((item, i) => (
              <span key={i} style={S.digestOutlineItem}>
                {i > 0 && <span style={S.digestOutlineArrow}>→</span>}
                {item}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Takeaway */}
      {(digest.takeawayCn || digest.takeaway) && (
        <div style={S.digestTakeaway}>
          💡 {hasCn ? digest.takeawayCn : digest.takeaway}
          {hasCn && digest.takeaway && (
            <span style={{ display: 'block', fontSize: 11, color: 'rgba(78,205,196,0.5)', marginTop: 2 }}>{digest.takeaway}</span>
          )}
        </div>
      )}
    </div>
  );
}

// ── Reading Panel (shared between desktop right-pane and mobile full-screen) ──
function ReadingPanel({ article, content, loading, onClose, onToggleRead, onArchive, onToggleStar, onTranslate, translating, digest, onTtsToggle, onTtsStop, ttsState, ttsProps, isMobile }) {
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
    <div style={isMobile ? S.mobileReader : S.readerPane}>
      {/* Top bar */}
      {isMobile && (
        <div style={S.mobileTopBar}>
          <button style={S.backBtn} onClick={onClose}><I.Back /></button>
          <span style={S.mobileTopTitle}>{fl(folder)}</span>
          <button style={{ ...S.readToggle, color: article.starred_at ? 'var(--yellow)' : 'rgba(232,230,225,0.2)' }} onClick={() => onToggleStar(article)}>
            <I.Star filled={!!article.starred_at} />
          </button>
          <button style={{ ...S.readToggle, color: 'rgba(232,230,225,0.3)' }} onClick={() => onArchive(article)}>
            <I.Archive />
          </button>
          <button
            style={{ ...S.readToggle, color: translating ? 'var(--accent)' : 'rgba(232,230,225,0.3)', opacity: translating ? 0.6 : 1 }}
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

        {/* Full content */}
        {loading ? (
          <div style={S.contentLoading}>加载全文...</div>
        ) : content ? (
          <div
            style={S.contentBody}
            dangerouslySetInnerHTML={{ __html: `<p style="margin:10px 0;line-height:1.8">${md2html(content)}</p>` }}
          />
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

// ── List Item ──
function ListItem({ article, active, onClick, onToggleRead, onToggleStar }) {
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

// ── 全部载入 button (2026-05-16, design docs 28 + 30) ───────────────────────
// One click → IDB bulk-populates every cloud article. Idempotent: rows
// whose `_content` is already cached are skipped silently. Re-clicking
// after a partial run only fetches what's still missing.
//
// 2026-05-16 UX fixes (design doc 30):
//   - Done state holds 6 s with solid teal bg + white text + ✓ icon
//   - Button stays disabled during done so user has time to register it
//   - No post-success refetch (caused list "加载中…" flicker)
//   - Mobile: icon-only with 36×36 tap target, label moves to title
const DONE_FLASH_MS = 6000;

function LoadAllButton({ inboxToken, isMobile = false }) {
  const [state, setState] = useState({ phase: 'idle', label: '全部载入' });
  const [tip, setTip] = useState('把云端所有文章一次性缓存到本地浏览器');
  const flashTimer = useRef(null);

  useEffect(() => () => { if (flashTimer.current) clearTimeout(flashTimer.current); }, []);

  const flashDone = (label) => {
    setState({ phase: 'done', label });
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => {
      setState({ phase: 'idle', label: '全部载入' });
    }, DONE_FLASH_MS);
  };

  const click = async () => {
    // Hard gate: only idle or error can start. done locks the button
    // for DONE_FLASH_MS so the user actually sees the completion state.
    if (state.phase !== 'idle' && state.phase !== 'error') return;
    if (!inboxToken) {
      setState({ phase: 'error', label: '未登录' });
      setTip('缺少 INBOX_TOKEN，无法访问云端 API');
      return;
    }
    setState({ phase: 'enumerate', label: '枚举中…' });
    setTip('正在从云端获取文章清单');
    try {
      const result = await loadAllArticles({
        inboxToken,
        onProgress: (p) => {
          if (p.phase === 'enumerate') {
            const t = p.total ?? '?';
            setState({ phase: 'enumerate', label: `枚举 ${p.loaded} / ${t}` });
          } else if (p.phase === 'content') {
            setState({ phase: 'content', label: `载入 ${p.loaded} / ${p.total}` });
            setTip(`已跳过本地命中 ${p.cached} 篇 · 正在补全缺失`);
          }
        },
      });
      if (result.errors > 0) {
        setState({ phase: 'error', label: `部分失败 (${result.fetched}/${result.fetched + result.errors})` });
        setTip(result.lastError || '部分文章载入失败，请重试');
      } else if (result.fetched === 0) {
        flashDone('✓ 本地已最新');
        setTip(`所有 ${result.total} 篇文章已在本地缓存中`);
      } else {
        flashDone(`✓ 已载入 ${result.fetched} 篇`);
        setTip(`本次新增缓存 ${result.fetched} 篇，跳过 ${result.cached} 篇`);
      }
      // Note: no onComplete refetch. The visible list is metadata-only
      // and didn't change; load-all wrote content bodies straight into
      // IDB, so the next click on any row reads the cached body. The
      // previous fetchArticles() call here caused a visible "加载中…"
      // flicker (design doc 30 §2).
    } catch (err) {
      setState({ phase: 'error', label: '载入失败 (重试)' });
      setTip(err?.message || '网络错误，请稍后重试');
    }
  };

  const busy = state.phase === 'enumerate' || state.phase === 'content';
  const done = state.phase === 'done';
  const err  = state.phase === 'error';

  // ── Mobile icon-only variant — 36×36 tap target, no text ────────────────
  if (isMobile) {
    return (
      <button
        type="button"
        onClick={click}
        disabled={busy || done}
        aria-label="全部载入"
        aria-live="polite"
        title={`${state.label} — ${tip}`}
        style={{
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          width: 36, height: 36, minWidth: 36,
          padding: 0,
          background: done ? '#5dafb8'
                    : busy ? 'rgba(93,175,184,0.10)'
                    : err  ? 'rgba(232,93,93,0.10)'
                    : 'rgba(255,255,255,0.04)',
          border: `1px solid ${done ? '#5dafb8'
                                : busy ? 'rgba(93,175,184,0.25)'
                                : err  ? 'rgba(232,93,93,0.25)'
                                : 'rgba(255,255,255,0.08)'}`,
          borderRadius: 8,
          color: done ? '#fff'
               : err  ? '#e85d5d'
               : 'rgba(232,230,225,0.7)',
          cursor: busy || done ? 'default' : 'pointer',
          fontFamily: 'var(--font-body)',
          transition: 'all .15s',
        }}
      >
        {done ? <span style={{ fontSize: 16, fontWeight: 700, lineHeight: 1 }}>✓</span> : <I.Download />}
      </button>
    );
  }

  // ── Desktop variant — icon + text label ─────────────────────────────────
  return (
    <button
      type="button"
      onClick={click}
      disabled={busy || done}
      aria-label="全部载入"
      aria-live="polite"
      title={tip}
      style={{
        display: 'inline-flex', alignItems: 'center', gap: 5,
        padding: '4px 9px',
        fontSize: 11,
        fontWeight: 600,
        background: done ? '#5dafb8'
                  : busy ? 'rgba(93,175,184,0.10)'
                  : err  ? 'rgba(232,93,93,0.10)'
                  : 'rgba(255,255,255,0.04)',
        border: `1px solid ${done ? '#5dafb8'
                              : busy ? 'rgba(93,175,184,0.25)'
                              : err  ? 'rgba(232,93,93,0.25)'
                              : 'rgba(255,255,255,0.08)'}`,
        borderRadius: 6,
        color: done ? '#fff'
             : err  ? '#e85d5d'
             : 'rgba(232,230,225,0.7)',
        cursor: busy || done ? 'default' : 'pointer',
        fontFamily: 'var(--font-body)',
        transition: 'all .15s',
      }}
    >
      <I.Download />
      <span>{state.label}</span>
    </button>
  );
}

// ── Main ──
export default function KnowledgePage() {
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
    try {
      const cached = await knowledgeRepo.getCachedArticles(filterShape);
      if (cached.articles.length > 0) {
        setArticles(cached.articles);
        setFilters(cached.filters);
        // Don't set total/pages from cache — server response will overwrite.
      }
    } catch { /* ignore cache failure */ }

    try {
      const p = new URLSearchParams({ page: String(page), limit: '20' });
      if (activeFolder) p.set('folder', activeFolder);
      if (activeTag) p.set('tag', activeTag);
      if (activeStatus) p.set('status', activeStatus);
      if (activeCorpusState) p.set('corpus_state', activeCorpusState);
      if (activeActionState) p.set('action_state', activeActionState);
      if (searchQuery) p.set('q', searchQuery);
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
  }, [page, activeFolder, activeTag, activeStatus, activeCorpusState, activeActionState, searchQuery, requestedOpenId, selectedId]);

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
  const enqueueKnowledgeMutation = useCallback(async (id, status) => {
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
    const nextReadAt = ns === 'read' ? new Date().toISOString() : null;
    setArticles(prev => prev.map(a => a.id === article.id ? { ...a, read_at: nextReadAt } : a));
    knowledgeRepo.patchArticle(article.id, { read_at: nextReadAt }).catch(() => {});
    try { await enqueueKnowledgeMutation(article.id, ns); }
    catch (e) { console.error(e); }
  }, [enqueueKnowledgeMutation]);

  const archiveArticle = useCallback(async (article) => {
    setArticles(prev => prev.filter(a => a.id !== article.id));
    setSelectedId(null);
    setTotal(t => Math.max(0, t - 1));
    knowledgeRepo.removeArticle(article.id).catch(() => {});
    try { await enqueueKnowledgeMutation(article.id, 'archive'); }
    catch (e) { console.error(e); }
  }, [enqueueKnowledgeMutation]);

  const toggleStar = useCallback(async (article) => {
    const ns = article.starred_at ? 'unstar' : 'star';
    const nextStarredAt = ns === 'star' ? new Date().toISOString() : null;
    setArticles(prev => prev.map(a => a.id === article.id ? { ...a, starred_at: nextStarredAt } : a));
    knowledgeRepo.patchArticle(article.id, { starred_at: nextStarredAt }).catch(() => {});
    try { await enqueueKnowledgeMutation(article.id, ns); }
    catch (e) { console.error(e); }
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
    );
  }

  return (
    <div style={S.shell}>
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

          {/* Search */}
          <form onSubmit={handleSearch} style={S.searchForm}>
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
            <select style={S.sel} value={activeCorpusState} onChange={e => { setActiveCorpusState(e.target.value); setPage(1); }}>
              <option value="">语料状态</option><option value="pending">待入语料</option><option value="ready">已入语料</option><option value="skipped">跳过语料</option>
            </select>
            <select style={S.sel} value={activeActionState} onChange={e => { setActiveActionState(e.target.value); setPage(1); }}>
              <option value="">行动状态</option><option value="pending">待判断</option><option value="converted">已行动化</option><option value="dismissed">已忽略</option>
            </select>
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
          {pages > 1 && (
            <div style={S.pager}>
              <button aria-label="首页" title="首页" style={{ ...S.pgBtn, opacity: page <= 1 ? .3 : 1 }} disabled={page <= 1} onClick={() => setPage(1)}><I.First /></button>
              <button aria-label="上一页" title="上一页" style={{ ...S.pgBtn, opacity: page <= 1 ? .3 : 1 }} disabled={page <= 1} onClick={() => setPage(p => Math.max(1, p-1))}><I.Left /></button>
              <span style={S.pgInfo}>{page}/{pages}</span>
              <button aria-label="下一页" title="下一页" style={{ ...S.pgBtn, opacity: page >= pages ? .3 : 1 }} disabled={page >= pages} onClick={() => setPage(p => Math.min(pages, p+1))}><I.Right /></button>
              <button aria-label="末页" title="末页" style={{ ...S.pgBtn, opacity: page >= pages ? .3 : 1 }} disabled={page >= pages} onClick={() => setPage(pages)}><I.Last /></button>
            </div>
          )}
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

// ── Styles ──
const S = {
  // Shell
  shell: { display: 'flex', minHeight: '100vh', background: 'linear-gradient(170deg,var(--bg-0),var(--bg-1) 40%,var(--bg-2))', fontFamily: "var(--font-body)", color: 'var(--text)' },

  // Left panel
  listPanel: { width: 380, minWidth: 380, maxWidth: 380, borderRight: '1px solid rgba(255,255,255,0.06)', display: 'flex', flexDirection: 'column', height: '100vh', position: 'sticky', top: 0 },
  listFull: { flex: 1, display: 'flex', flexDirection: 'column', minHeight: '100dvh' },
  listHeader: { padding: '14px 16px 8px', borderBottom: '1px solid rgba(255,255,255,0.06)', flexShrink: 0 },
  listHeaderTop: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 },
  homeLink: { color: 'rgba(232,230,225,0.35)', textDecoration: 'none', display: 'flex' },
  listTitle: { margin: 0, fontSize: 16, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6, flex: 1 },
  listCount: { fontSize: 11, color: 'rgba(232,230,225,0.3)', background: 'rgba(255,255,255,0.06)', padding: '2px 8px', borderRadius: 10 },
  searchForm: { marginBottom: 8 },
  searchBox: { display: 'flex', alignItems: 'center', gap: 6, background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.07)', borderRadius: 8, padding: '6px 10px', color: 'rgba(232,230,225,0.35)' },
  searchInp: { flex: 1, background: 'none', border: 'none', outline: 'none', color: 'var(--text)', fontSize: 12 },
  filterRow: { display: 'flex', gap: 6, flexWrap: 'wrap' },
  sel: { background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.07)', borderRadius: 5, color: 'var(--text)', fontSize: 11, padding: '3px 6px', outline: 'none', cursor: 'pointer' },
  clearBtn: { background: 'none', border: '1px solid rgba(232,130,100,0.25)', borderRadius: 5, color: 'rgba(232,130,100,0.7)', fontSize: 11, padding: '2px 8px', cursor: 'pointer' },

  listScroll: { flex: 1, overflowY: 'auto' },

  // List item
  item: { padding: '12px 16px', borderBottom: '1px solid rgba(255,255,255,0.03)', cursor: 'pointer', transition: 'background .15s' },
  itemTop: { display: 'flex', alignItems: 'flex-start', gap: 8 },
  itemCheck: { background: 'none', border: 'none', cursor: 'pointer', padding: 2, display: 'flex', flexShrink: 0, marginTop: 2 },
  itemTitle: { margin: 0, fontSize: 13, lineHeight: 1.5, flex: 1 },
  itemSummary: { margin: '4px 0 0 22px', fontSize: 11, color: 'rgba(232,230,225,0.35)', lineHeight: 1.5, overflow: 'hidden', textOverflow: 'ellipsis', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' },
  itemMeta: { display: 'flex', gap: 8, marginTop: 4, marginLeft: 22, fontSize: 10 },
  itemFolder: { color: 'var(--accent)', fontWeight: 500 },
  itemTime: { color: 'rgba(232,230,225,0.25)' },
  itemTags: { display: 'flex', gap: 3, marginTop: 5, marginLeft: 22, flexWrap: 'wrap' },
  itemTag: { background: 'rgba(78,205,196,0.08)', border: '1px solid rgba(78,205,196,0.12)', borderRadius: 3, padding: '0 5px', fontSize: 9, color: 'rgba(78,205,196,0.7)' },
  itemTagMore: { fontSize: 9, color: 'rgba(232,230,225,0.2)' },
  ytBadge: { display: 'inline-flex', alignItems: 'center', color: '#ff4444', marginRight: 4 },

  // Right reader pane (desktop)
  readerPane: { flex: 1, height: '100vh', display: 'flex', flexDirection: 'column', position: 'sticky', top: 0 },
  readerScroll: { flex: 1, overflowY: 'auto', padding: '28px 36px 60px' },
  readerEmpty: { flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 12 },
  readerEmptyText: { color: 'rgba(232,230,225,0.15)', fontSize: 14 },

  // Mobile reader (fullscreen)
  mobileReader: { position: 'fixed', inset: 0, background: 'var(--bg-0)', zIndex: 100, display: 'flex', flexDirection: 'column' },
  mobileTopBar: { display: 'flex', alignItems: 'center', padding: '14px 16px', borderBottom: '1px solid var(--border)', gap: 10, flexShrink: 0, background: 'var(--glass)', backdropFilter: 'blur(12px)', WebkitBackdropFilter: 'blur(12px)' },
  backBtn: { background: 'none', border: 'none', color: 'var(--primary)', cursor: 'pointer', padding: 6, display: 'flex', minWidth: 32, minHeight: 32, alignItems: 'center', justifyContent: 'center' },
  mobileTopTitle: { flex: 1, fontSize: 13, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  readToggle: { background: 'none', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4, fontSize: 12, minWidth: 32, minHeight: 32 },
  mobileScroll: { flex: 1, overflowY: 'auto', padding: '20px 20px 60px', WebkitOverflowScrolling: 'touch' },

  // Reader content
  readerTitle: { margin: '0 0 12px', fontSize: 20, fontWeight: 700, lineHeight: 1.4, fontFamily: 'var(--font-display)' },
  readerMeta: { display: 'flex', gap: 12, alignItems: 'center', marginBottom: 12, fontSize: 12, flexWrap: 'wrap' },
  sourceInfo: { marginBottom: 10, fontSize: 13 },
  sourceName: { color: 'var(--primary)', fontWeight: 600 },
  sourceAuthor: { color: 'rgba(232,230,225,0.5)' },
  rMetaFolder: { color: 'var(--accent)', fontWeight: 600 },
  rMetaTime: { color: 'rgba(232,230,225,0.35)' },
  rMetaChannel: { color: 'rgba(232,230,225,0.2)', textTransform: 'uppercase', fontSize: 10 },
  rMetaLink: { color: 'rgba(232,230,225,0.35)', display: 'flex', alignItems: 'center', gap: 3, textDecoration: 'none', fontSize: 11 },
  rTags: { display: 'flex', gap: 4, marginBottom: 16, flexWrap: 'wrap' },
  rTag: { background: 'rgba(78,205,196,0.1)', border: '1px solid rgba(78,205,196,0.15)', borderRadius: 4, padding: '2px 8px', fontSize: 11, color: 'rgba(78,205,196,0.8)' },

  // AI Summary card
  aiSummary: { background: 'rgba(124,111,224,0.06)', border: '1px solid rgba(124,111,224,0.12)', borderRadius: 10, padding: '14px 16px', marginBottom: 20 },
  aiSummaryHead: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: 'var(--accent)', marginBottom: 6 },
  aiSummaryText: { margin: 0, fontSize: 13, lineHeight: 1.7, color: 'rgba(232,230,225,0.7)' },

  // YouTube
  ytWrap: { position: 'relative', width: '100%', paddingBottom: '56.25%', marginBottom: 20, borderRadius: 10, overflow: 'hidden', background: '#000' },
  ytFrame: { position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', border: 'none' },

  // Content
  contentLoading: { textAlign: 'center', padding: 24, color: 'rgba(232,230,225,0.25)', fontSize: 12 },
  noContent: { textAlign: 'center', padding: '32px 16px', background: 'rgba(255,255,255,0.02)', borderRadius: 10, marginTop: 16 },
  noContentText: { color: 'rgba(232,230,225,0.35)', fontSize: 13, margin: '0 0 12px' },
  noContentLink: { color: 'var(--primary)', fontSize: 13, textDecoration: 'none', fontWeight: 500 },
  contentBody: { fontSize: 14, lineHeight: 1.85, color: 'rgba(232,230,225,0.72)', overflowWrap: 'break-word', wordBreak: 'break-word', maxWidth: '100%', overflow: 'hidden' },

  // Reader bottom actions
  readerBottom: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 32, paddingTop: 16, borderTop: '1px solid rgba(255,255,255,0.05)' },
  markReadBtn: { border: 'none', borderRadius: 8, padding: '8px 16px', fontSize: 12, cursor: 'pointer', fontWeight: 600 },
  archiveBtn: { background: 'rgba(212,169,106,0.1)', border: '1px solid rgba(212,169,106,0.2)', borderRadius: 8, padding: '8px 14px', fontSize: 12, cursor: 'pointer', fontWeight: 500, color: 'rgba(212,169,106,0.8)', display: 'flex', alignItems: 'center', gap: 4 },
  starBtn: { background: 'none', border: '1px solid rgba(232,169,62,0.2)', borderRadius: 8, padding: '8px 14px', fontSize: 12, cursor: 'pointer', fontWeight: 500, display: 'flex', alignItems: 'center', gap: 4 },
  translateBtn: { background: 'rgba(78,205,196,0.08)', border: '1px solid rgba(78,205,196,0.2)', borderRadius: 8, padding: '8px 14px', fontSize: 12, cursor: 'pointer', fontWeight: 500, color: 'rgba(78,205,196,0.8)', display: 'flex', alignItems: 'center', gap: 4 },
  ttsBtn: { background: 'rgba(78,205,196,0.08)', border: '1px solid rgba(78,205,196,0.2)', borderRadius: 8, padding: '8px 14px', fontSize: 12, cursor: 'pointer', fontWeight: 500, color: 'rgba(78,205,196,0.8)', display: 'flex', alignItems: 'center', gap: 4 },
  ttsStopBtn: { background: 'rgba(232,130,100,0.1)', border: '1px solid rgba(232,130,100,0.25)', borderRadius: 8, padding: '8px 10px', fontSize: 12, cursor: 'pointer', color: 'rgba(232,130,100,0.7)', display: 'flex', alignItems: 'center' },
  digestBtn: { background: 'rgba(124,111,224,0.08)', border: '1px solid rgba(124,111,224,0.2)', borderRadius: 8, padding: '8px 14px', fontSize: 12, cursor: 'pointer', fontWeight: 500, color: 'rgba(124,111,224,0.8)', display: 'flex', alignItems: 'center', gap: 4 },

  // Digest Card
  digestCard: { background: 'linear-gradient(135deg, rgba(124,111,224,0.06), rgba(78,205,196,0.04))', border: '1px solid rgba(124,111,224,0.15)', borderRadius: 12, padding: '16px 18px', marginBottom: 20 },
  digestHeader: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 600, color: 'rgba(124,111,224,0.9)', marginBottom: 10 },
  digestMeta: { marginLeft: 'auto', fontSize: 10, fontWeight: 400, color: 'rgba(232,230,225,0.35)' },
  digestOneLiner: { margin: '0 0 12px', fontSize: 14, fontWeight: 600, lineHeight: 1.6, color: 'rgba(232,230,225,0.85)' },
  digestSection: { marginBottom: 10 },
  digestSectionTitle: { fontSize: 10, fontWeight: 600, color: 'rgba(124,111,224,0.6)', textTransform: 'uppercase', letterSpacing: 1, marginBottom: 6 },
  digestList: { margin: 0, paddingLeft: 18, listStyle: 'none' },
  digestListItem: { position: 'relative', fontSize: 12, lineHeight: 1.7, color: 'rgba(232,230,225,0.65)', paddingLeft: 2, marginBottom: 2, listStyle: 'disc' },
  digestOutline: { display: 'flex', flexWrap: 'wrap', gap: 2, alignItems: 'center' },
  digestOutlineItem: { fontSize: 11, color: 'rgba(232,230,225,0.55)', display: 'inline-flex', alignItems: 'center' },
  digestOutlineArrow: { color: 'rgba(78,205,196,0.4)', margin: '0 4px', fontSize: 10 },
  digestTakeaway: { marginTop: 10, padding: '8px 12px', background: 'rgba(78,205,196,0.06)', borderRadius: 6, fontSize: 12, color: 'rgba(78,205,196,0.8)', lineHeight: 1.6 },
  digestLoading: { display: 'flex', alignItems: 'center', gap: 6, padding: '14px 18px', background: 'rgba(124,111,224,0.04)', border: '1px solid rgba(124,111,224,0.1)', borderRadius: 12, marginBottom: 20, fontSize: 12, color: 'rgba(124,111,224,0.6)' },

  // TTS Player Bar (floating at bottom of reader)
  ttsPlayer: { position: 'sticky', bottom: 0, background: 'rgba(8,12,18,0.92)', backdropFilter: 'blur(16px)', WebkitBackdropFilter: 'blur(16px)', borderTop: '1px solid rgba(78,205,196,0.15)', padding: '0 16px 12px', zIndex: 50 },
  ttsProgressTrack: { position: 'relative', height: 20, cursor: 'pointer', display: 'flex', alignItems: 'center', paddingTop: 8, background: 'transparent' },
  ttsProgressFill: { position: 'absolute', top: 12, left: 0, height: 3, background: 'var(--primary)', borderRadius: 2, transition: 'width 0.15s ease' },
  ttsProgressThumb: { position: 'absolute', top: 8, width: 10, height: 10, background: 'var(--primary)', borderRadius: '50%', transform: 'translateX(-5px)', transition: 'left 0.15s ease', boxShadow: '0 0 6px rgba(78,205,196,0.5)' },
  ttsControls: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 4 },
  ttsTime: { fontSize: 10, color: 'rgba(232,230,225,0.35)', minWidth: 50 },
  ttsControlBtns: { display: 'flex', gap: 12, alignItems: 'center' },
  ttsCtrl: { background: 'none', border: 'none', color: 'rgba(232,230,225,0.7)', cursor: 'pointer', padding: 4, display: 'flex', alignItems: 'center' },
  ttsSpeedBtn: { background: 'rgba(78,205,196,0.12)', border: '1px solid rgba(78,205,196,0.2)', borderRadius: 4, padding: '2px 8px', fontSize: 11, fontWeight: 600, color: 'var(--primary)', cursor: 'pointer', minWidth: 36, textAlign: 'center' },
  ttsVoiceBtn: { background: 'rgba(124,111,224,0.12)', border: '1px solid rgba(124,111,224,0.2)', borderRadius: 4, padding: '2px 8px', fontSize: 11, fontWeight: 500, color: 'rgba(124,111,224,0.9)', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' },
  voiceDropdown: { position: 'absolute', bottom: '100%', left: 0, marginBottom: 6, background: 'rgba(18,22,30,0.96)', border: '1px solid rgba(124,111,224,0.2)', borderRadius: 8, padding: 4, minWidth: 120, zIndex: 100, backdropFilter: 'blur(12px)', boxShadow: '0 -4px 20px rgba(0,0,0,0.5)' },
  voiceOption: { display: 'block', width: '100%', background: 'none', border: 'none', color: 'rgba(232,230,225,0.7)', fontSize: 12, padding: '7px 12px', cursor: 'pointer', textAlign: 'left', borderRadius: 4 },
  openOriginal: { display: 'flex', alignItems: 'center', gap: 4, color: 'rgba(232,230,225,0.3)', fontSize: 11, textDecoration: 'none' },

  // Pager
  pager: { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12, padding: '14px 0' },
  pgBtn: { background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.07)', borderRadius: 6, color: 'var(--text)', padding: '5px 8px', cursor: 'pointer', display: 'flex' },
  pgInfo: { fontSize: 11, color: 'rgba(232,230,225,0.4)' },

  empty: { textAlign: 'center', padding: 40, color: 'rgba(232,230,225,0.25)', fontSize: 12 },
};

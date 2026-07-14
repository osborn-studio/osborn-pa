'use client';
import { useState, useEffect, useCallback, useRef } from 'react';
import { hdrs } from './helpers';

// ── TTS: MiniMax API + Audio element playback with voice selection ──
export function cleanTextForSpeech(text) {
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
export function splitChunks(text, maxLen = 2500) {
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

export const SPEED_OPTIONS = [1, 1.5, 2];

export const TTS_VOICES = [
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

export function getSavedVoice() {
  if (typeof window === 'undefined') return TTS_VOICES[0].id;
  return localStorage.getItem('tts-voice') || TTS_VOICES[0].id;
}

export function useTts() {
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

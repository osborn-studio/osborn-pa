'use client';
import { useState, useRef } from 'react';
import { I } from './icons';
import { S } from './styles';
import { TTS_VOICES } from './useTts';

// ── TTS Player Bar (floating, shows when playing/paused/loading) ──
export default function TtsPlayerBar({ ttsState, progress, speed, voice, onToggle, onStop, onSeek, onSkip, onCycleSpeed, onChangeVoice }) {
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

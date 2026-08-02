'use client';
import { useState, useRef, useCallback, useEffect } from 'react';

// ─── State machine: IDLE → LISTENING → PROCESSING → RESULT/ERROR → IDLE
const STATES = { IDLE: 'idle', LISTENING: 'listening', PROCESSING: 'processing', RESULT: 'result', ERROR: 'error' };

// ─── Check Web Speech API support
function getSpeechRecognition() {
  if (typeof window === 'undefined') return null;
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

export default function VoiceCommandFAB() {
  const [state, setState] = useState(STATES.IDLE);
  const [transcript, setTranscript] = useState('');
  const [response, setResponse] = useState(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [history, setHistory] = useState([]);
  const [textInput, setTextInput] = useState('');
  const [showTextFallback, setShowTextFallback] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const recognitionRef = useRef(null);
  const timeoutRef = useRef(null);
  const debounceRef = useRef(false);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
      if (recognitionRef.current) {
        try { recognitionRef.current.abort(); } catch {}
      }
    };
  }, []);

  useEffect(() => {
    const media = window.matchMedia('(max-width: 600px)');
    const updateMobile = () => setIsMobile(media.matches);
    updateMobile();
    media.addEventListener?.('change', updateMobile);
    return () => media.removeEventListener?.('change', updateMobile);
  }, []);

  const startListening = useCallback(() => {
    if (debounceRef.current) return;
    debounceRef.current = true;
    setTimeout(() => { debounceRef.current = false; }, 3000);

    const SpeechRecognition = getSpeechRecognition();
    if (!SpeechRecognition) {
      setShowTextFallback(true);
      setPanelOpen(true);
      return;
    }

    const recognition = new SpeechRecognition();
    recognition.lang = 'zh-CN';
    recognition.continuous = false;
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    recognitionRef.current = recognition;

    recognition.onstart = () => {
      setState(STATES.LISTENING);
      setPanelOpen(true);
      setTranscript('');
      setResponse(null);
    };

    recognition.onresult = (event) => {
      const text = event.results[0]?.[0]?.transcript || '';
      setTranscript(text);
      if (text.trim()) {
        processCommand(text.trim());
      } else {
        setState(STATES.ERROR);
        setResponse({ response: '没听清，请再说一次。' });
        setTimeout(() => setState(STATES.IDLE), 3000);
      }
    };

    recognition.onerror = (event) => {
      if (event.error === 'not-allowed') {
        setResponse({ response: '请允许麦克风权限后再试。' });
        setState(STATES.ERROR);
      } else if (event.error === 'no-speech') {
        setResponse({ response: '没听到声音，请再试一次。' });
        setState(STATES.ERROR);
      } else {
        setShowTextFallback(true);
        setState(STATES.ERROR);
        setResponse({ response: '语音识别不可用，请用文字输入。' });
      }
      setTimeout(() => setState(STATES.IDLE), 3000);
    };

    recognition.onend = () => {
      if (state === STATES.LISTENING) {
        // Speech ended without result — Safari silent fail
        if (!transcript) {
          setShowTextFallback(true);
          setResponse({ response: '语音识别超时，请用文字输入。' });
          setState(STATES.ERROR);
          setTimeout(() => setState(STATES.IDLE), 3000);
        }
      }
    };

    // Safari silent fail timeout
    timeoutRef.current = setTimeout(() => {
      if (recognitionRef.current && state === STATES.LISTENING) {
        try { recognitionRef.current.abort(); } catch {}
        setShowTextFallback(true);
        setResponse({ response: '语音识别超时，请用文字输入。' });
        setState(STATES.ERROR);
        setTimeout(() => setState(STATES.IDLE), 3000);
      }
    }, 8000);

    try {
      recognition.start();
    } catch {
      setShowTextFallback(true);
      setState(STATES.ERROR);
    }
  }, [state, transcript]);

  const stopListening = useCallback(() => {
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    if (recognitionRef.current) {
      try { recognitionRef.current.stop(); } catch {}
    }
  }, []);

  const processCommand = async (text) => {
    setState(STATES.PROCESSING);
    setTranscript(text);

    try {
      const res = await fetch('/api/voice-command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ transcript: text }),
      });
      const data = await res.json();

      setResponse(data);
      setState(STATES.RESULT);

      // Add to history
      setHistory(h => [{ transcript: text, ...data, time: new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) }, ...h].slice(0, 10));

      // Handle navigation
      if (data.action === 'navigate' && data.result?.navigate) {
        setTimeout(() => { window.location.href = data.result.navigate; }, 1000);
      }

      // Auto-dismiss after 4s
      setTimeout(() => { setState(STATES.IDLE); }, 4000);

      // TTS response (browser built-in, free)
      if (data.response && 'speechSynthesis' in window) {
        const utter = new SpeechSynthesisUtterance(data.response);
        utter.lang = 'zh-CN';
        utter.rate = 1.1;
        utter.volume = 0.7;
        window.speechSynthesis.speak(utter);
      }
    } catch (err) {
      setResponse({ response: 'OSBORN 暂时无法响应，请稍后再试。' });
      setState(STATES.ERROR);
      setTimeout(() => setState(STATES.IDLE), 3000);
    }
  };

  const handleTextSubmit = (e) => {
    e.preventDefault();
    if (textInput.trim()) {
      processCommand(textInput.trim());
      setTextInput('');
    }
  };

  // Mobile: press-and-hold to record, release to stop
  // Desktop: also supports click-to-start, click-to-stop
  const pressTimerRef = useRef(null);
  const isPressHoldRef = useRef(false);

  const handlePointerDown = (e) => {
    e.preventDefault();
    if (state === STATES.PROCESSING) return;

    // Start a timer: if held >300ms, treat as press-and-hold
    isPressHoldRef.current = false;
    pressTimerRef.current = setTimeout(() => {
      isPressHoldRef.current = true;
      if (state !== STATES.LISTENING) startListening();
    }, 300);
  };

  const handlePointerUp = (e) => {
    e.preventDefault();
    if (pressTimerRef.current) clearTimeout(pressTimerRef.current);

    if (isPressHoldRef.current) {
      // Press-and-hold release: stop recording
      if (state === STATES.LISTENING) stopListening();
      isPressHoldRef.current = false;
    } else {
      // Quick tap: toggle
      if (state === STATES.LISTENING) {
        stopListening();
      } else if (state === STATES.IDLE || state === STATES.ERROR || state === STATES.RESULT) {
        startListening();
      }
    }
  };

  const handlePointerCancel = () => {
    if (pressTimerRef.current) clearTimeout(pressTimerRef.current);
    isPressHoldRef.current = false;
  };

  // ─── Styles ───────────────────────────────────────────────────────
  const fabStyle = {
    position: 'fixed', zIndex: 1000,
    bottom: 'calc(24px + env(safe-area-inset-bottom, 0px))',
    right: 20,
    width: 52, height: 52, borderRadius: '50%',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    cursor: 'pointer', border: 'none',
    fontFamily: 'var(--font-body)',
    transition: 'all 0.2s',
    ...({
      [STATES.IDLE]: {
        background: 'var(--glass)', backdropFilter: 'blur(12px)', WebkitBackdropFilter: 'blur(12px)',
        border: '1px solid var(--border-glow)',
        boxShadow: '0 0 20px rgba(78,205,196,0.1)',
        color: 'var(--primary)',
      },
      [STATES.LISTENING]: {
        background: 'var(--primary)', border: '2px solid var(--primary-bright)',
        boxShadow: '0 0 30px rgba(78,205,196,0.4)',
        color: '#0a1628',
        animation: 'jarvis-pulse 1s ease-in-out infinite',
      },
      [STATES.PROCESSING]: {
        background: 'var(--bg-3)', border: '1px solid var(--border-glow)',
        boxShadow: '0 0 15px rgba(78,205,196,0.15)',
        color: 'var(--primary)',
      },
      [STATES.RESULT]: {
        background: 'rgba(74,222,128,0.15)', border: '1px solid rgba(74,222,128,0.3)',
        boxShadow: '0 0 20px rgba(74,222,128,0.15)',
        color: 'var(--green)',
      },
      [STATES.ERROR]: {
        background: 'rgba(248,113,113,0.1)', border: '1px solid rgba(248,113,113,0.3)',
        color: 'var(--red)',
      },
    }[state]),
  };

  const panelStyle = {
    position: 'fixed', zIndex: 999,
    bottom: 'calc(86px + env(safe-area-inset-bottom, 0px))',
    right: 16, width: 'min(360px, calc(100vw - 32px))',
    background: 'var(--glass)', backdropFilter: 'blur(16px)', WebkitBackdropFilter: 'blur(16px)',
    border: '1px solid var(--border-glow)', borderRadius: 'var(--radius-lg)',
    boxShadow: '0 0 40px rgba(78,205,196,0.08), 0 24px 48px rgba(0,0,0,0.4)',
    overflow: 'hidden',
    transition: 'all 0.2s ease-out',
    transform: panelOpen ? 'translateY(0) scale(1)' : 'translateY(10px) scale(0.95)',
    opacity: panelOpen ? 1 : 0,
    pointerEvents: panelOpen ? 'auto' : 'none',
  };

  // Mobile: position above bottom nav
  if (isMobile) {
    fabStyle.bottom = 'calc(76px + env(safe-area-inset-bottom, 0px))';
    fabStyle.right = 16;
    panelStyle.bottom = 'calc(138px + env(safe-area-inset-bottom, 0px))';
  }

  const micIcon = state === STATES.LISTENING ? '🔴' : state === STATES.PROCESSING ? '⏳' : state === STATES.RESULT ? '✓' : '🎙';

  return (
    <>
      {/* FAB */}
      <button
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onContextMenu={e => e.preventDefault()}
        style={{ ...fabStyle, touchAction: 'none', userSelect: 'none', WebkitUserSelect: 'none' }}
        title="长按说话，松开发送"
        aria-label="Voice command"
      >
        <span style={{ fontSize: 20, pointerEvents: 'none' }}>{micIcon}</span>
      </button>

      {/* Panel */}
      <div style={panelStyle}>
        {/* Header */}
        <div style={{
          padding: '10px 14px', borderBottom: '1px solid var(--border)',
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        }}>
          <span style={{ fontSize: 12, fontFamily: 'var(--font-mono)', color: 'var(--primary)', fontWeight: 500 }}>
            OSBORN VOICE
          </span>
          <button onClick={() => setPanelOpen(false)} style={{
            background: 'none', border: 'none', color: 'var(--text-dim)', cursor: 'pointer', fontSize: 14,
          }}>✕</button>
        </div>

        {/* Current state */}
        <div style={{ padding: '12px 14px' }}>
          {state === STATES.LISTENING && (
            <div style={{ fontSize: 13, color: 'var(--primary)', display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ width: 8, height: 8, borderRadius: '50%', background: 'var(--primary)', animation: 'jarvis-pulse 0.8s ease-in-out infinite' }} />
              正在听...
            </div>
          )}
          {state === STATES.PROCESSING && (
            <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
              {transcript && <div style={{ marginBottom: 6, color: 'var(--text)', fontSize: 13 }}>"{transcript}"</div>}
              <span style={{ color: 'var(--primary)' }}>处理中...</span>
            </div>
          )}
          {(state === STATES.RESULT || state === STATES.ERROR) && response && (
            <div>
              {transcript && <div style={{ fontSize: 12, color: 'var(--text-dim)', marginBottom: 6 }}>"{transcript}"</div>}
              <div style={{ fontSize: 13, color: state === STATES.RESULT ? 'var(--text)' : 'var(--red)', lineHeight: 1.5 }}>
                {response.response}
              </div>
              {response.action && response.action !== 'unknown' && (
                <div style={{ fontSize: 11, color: 'var(--text-dim)', marginTop: 6, fontFamily: 'var(--font-mono)' }}>
                  → {response.action} {response.result?.success === false ? '(failed)' : ''}
                </div>
              )}
            </div>
          )}
          {state === STATES.IDLE && !response && (
            <div style={{ fontSize: 12, color: 'var(--text-dim)', textAlign: 'center', padding: '8px 0' }}>
              点击麦克风按钮开始说话
            </div>
          )}
        </div>

        {/* Text fallback */}
        {showTextFallback && (
          <form onSubmit={handleTextSubmit} style={{
            padding: '0 14px 12px', display: 'flex', gap: 8,
          }}>
            <input
              value={textInput}
              onChange={e => setTextInput(e.target.value)}
              placeholder="输入指令..."
              style={{
                flex: 1, padding: '7px 10px', fontSize: 13,
                background: 'rgba(13,20,32,0.6)', border: '1px solid var(--border)',
                borderRadius: 'var(--radius-md)', color: 'var(--text)',
                outline: 'none', fontFamily: 'var(--font-body)',
              }}
              autoFocus
            />
            <button type="submit" style={{
              padding: '7px 12px', background: 'var(--primary)', color: '#0a1628',
              border: 'none', borderRadius: 'var(--radius-md)', fontSize: 12, fontWeight: 600, cursor: 'pointer',
            }}>发送</button>
          </form>
        )}

        {/* History */}
        {history.length > 0 && (
          <div style={{ borderTop: '1px solid var(--border)', maxHeight: 180, overflowY: 'auto' }}>
            {history.map((h, i) => (
              <div key={i} style={{
                padding: '8px 14px', borderBottom: '1px solid var(--border)',
                fontSize: 12, display: 'flex', gap: 8,
              }}>
                <span style={{ color: 'var(--text-dim)', fontFamily: 'var(--font-mono)', flexShrink: 0 }}>{h.time}</span>
                <div style={{ flex: 1 }}>
                  <div style={{ color: 'var(--text-muted)' }}>"{h.transcript}"</div>
                  <div style={{ color: 'var(--text)', marginTop: 2 }}>{h.response}</div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

'use client';
// MicButton.jsx — 语音输入按钮
// 点击开始录音，说话内容实时填入目标输入框
// 依赖浏览器原生 SpeechRecognition（Chrome/Edge 完整支持，Safari 部分支持）
import { useState, useRef, useEffect } from "react";
import { I } from "./lib";

export default function MicButton({ onTranscript, lang = "zh-CN", style = {} }) {
  const [listening, setListening] = useState(false);
  const [supported, setSupported] = useState(false);
  const recRef = useRef(null);

  useEffect(() => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (SR) setSupported(true);
  }, []);

  const toggle = () => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return;

    if (listening) {
      recRef.current?.stop();
      return;
    }

    const rec = new SR();
    rec.lang = lang;
    rec.continuous = false;
    rec.interimResults = true;

    rec.onresult = (e) => {
      const transcript = Array.from(e.results)
        .map(r => r[0].transcript)
        .join("");
      onTranscript(transcript);
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);

    recRef.current = rec;
    try { rec.start(); setListening(true); } catch { setListening(false); }
  };

  if (!supported) return null;

  return (
    <button
      type="button"
      onClick={toggle}
      title={listening ? "点击停止录音" : "点击语音输入"}
      style={{
        background: listening
          ? "rgba(232,90,90,.15)"
          : "rgba(255,255,255,.05)",
        border: listening
          ? "1px solid rgba(232,90,90,.4)"
          : "1px solid rgba(255,255,255,.08)",
        borderRadius: 6,
        color: listening ? "#e85d5d" : "rgba(232,230,225,.45)",
        padding: "0 8px",
        cursor: "pointer",
        display: "flex",
        alignItems: "center",
        gap: 4,
        fontSize: 11,
        height: "100%",
        minHeight: 28,
        flexShrink: 0,
        transition: "all .2s",
        ...style,
      }}
    >
      {listening ? <><I.MicOff /><span style={{ fontSize: 10 }}>录音中</span></> : <I.Mic />}
    </button>
  );
}

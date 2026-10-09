'use client';
// app/clip/page.js — quick clip page for a signed-in browser (second-user design §3.3, P0-c).
// The page embeds no bearer: /api/knowledge-save is called with the session cookie from this
// same-origin page, and the server resolves the signed-in user (a non-owner is saved canonical-only).
import { useState, useEffect } from 'react';

const SAVE_OPTIONS = (body) => ({
  method: 'POST',
  credentials: 'same-origin',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

export default function ClipPage() {
  const [url, setUrl] = useState('');
  const [status, setStatus] = useState('idle'); // idle, saving, saved, duplicate, error
  const [result, setResult] = useState(null);
  const [pasteMode, setPasteMode] = useState(false);

  // Check URL param (from bookmarklet/share)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const u = params.get('url');
    if (u) {
      setUrl(u);
      // Auto-save if URL provided
      saveUrl(u);
    }
  }, []);

  const save = async (body) => {
    setStatus('saving');
    try {
      const res = await fetch('/api/knowledge-save', SAVE_OPTIONS(body));
      if (res.status === 401) {
        setResult({ error: '请先登录', login: true });
        setStatus('error');
        return;
      }
      const data = await res.json();
      setResult(data);
      if (data.ok) {
        setStatus(data.status === 'duplicate' ? 'duplicate' : 'saved');
      } else {
        setStatus('error');
      }
    } catch (err) {
      setResult({ error: err.message });
      setStatus('error');
    }
  };

  const saveUrl = (targetUrl) => { if (targetUrl) return save({ type: 'url', content: targetUrl, channel: 'mobile_clip' }); };
  const saveText = (text) => { if (text) return save({ type: 'text', content: text, channel: 'mobile_clip' }); };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (pasteMode) {
      saveText(url);
    } else {
      saveUrl(url);
    }
  };

  return (
    <div style={S.container}>
      <div style={S.card}>
        {/* Header */}
        <div style={S.header}>
          <div style={S.logo}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/>
            </svg>
          </div>
          <h1 style={S.title}>OSBORN Clipper</h1>
        </div>

        {/* Mode toggle */}
        <div style={S.modeRow}>
          <button style={{ ...S.modeBtn, ...(pasteMode ? {} : S.modeBtnActive) }} onClick={() => setPasteMode(false)}>链接</button>
          <button style={{ ...S.modeBtn, ...(pasteMode ? S.modeBtnActive : {}) }} onClick={() => setPasteMode(true)}>文字</button>
        </div>

        {/* Input */}
        <form onSubmit={handleSubmit}>
          {pasteMode ? (
            <textarea
              style={S.textarea}
              placeholder="粘贴要保存的文字内容..."
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              rows={5}
            />
          ) : (
            <input
              style={S.input}
              type="url"
              placeholder="粘贴文章链接..."
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              autoFocus
            />
          )}

          <button
            style={{ ...S.saveBtn, opacity: !url || status === 'saving' ? 0.5 : 1 }}
            disabled={!url || status === 'saving'}
            type="submit"
          >
            {status === 'saving' ? '保存中...' : status === 'saved' ? '✓ 已保存' : status === 'duplicate' ? '📎 已存在' : '保存到知识库'}
          </button>
        </form>

        {/* Result */}
        {result && status !== 'idle' && status !== 'saving' && (
          <div style={{ ...S.result, background: status === 'error' ? 'rgba(232,93,93,0.1)' : 'rgba(93,175,184,0.08)' }}>
            {status === 'saved' && (
              <>
                <p style={S.resultTitle}>{result.title}</p>
                <p style={S.resultMeta}>{result.folder} · {(result.tags || []).join(', ')}</p>
                {result.canonical?.deep_link_candidates?.web_reader && (
                  <a href={result.canonical.deep_link_candidates.web_reader} style={S.resultLink}>打开已保存条目 →</a>
                )}
              </>
            )}
            {status === 'duplicate' && (
              <>
                <p style={S.resultTitle}>📎 {result.title}</p>
                {result.canonical?.deep_link_candidates?.web_reader && (
                  <a href={result.canonical.deep_link_candidates.web_reader} style={S.resultLink}>打开现有条目 →</a>
                )}
              </>
            )}
            {status === 'error' && (
              <>
                <p style={{ ...S.resultTitle, color: 'var(--red)' }}>❌ {result.error || '保存失败'}</p>
                {result.login && <a href="/login?next=/clip" style={S.resultLink}>去登录 →</a>}
              </>
            )}
          </div>
        )}

        {/* Links */}
        <div style={S.footer}>
          <a href="/knowledge" style={S.footerLink}>打开阅读器 →</a>
          <a href="/" style={S.footerLink}>返回首页</a>
        </div>

        {/* Bookmarklet instructions */}
        <details style={S.help}>
          <summary style={S.helpSummary}>iPhone 快捷方式</summary>
          <div style={S.helpBody}>
            <p>在 Safari 中添加书签，将地址改为：</p>
            <code style={S.helpCode}>javascript:void(window.open('https://osbornpa.com/clip?url='+encodeURIComponent(location.href)))</code>
            <p style={{ marginTop: 8 }}>之后在任何网页点击这个书签即可剪藏。</p>
          </div>
        </details>
      </div>
    </div>
  );
}

const S = {
  container: { minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg-0)', fontFamily: "var(--font-body)", padding: 16 },
  card: { width: 'min(400px, 100%)', background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 16, padding: '28px 24px' },
  header: { display: 'flex', alignItems: 'center', gap: 10, marginBottom: 20 },
  logo: { width: 36, height: 36, borderRadius: 10, background: 'linear-gradient(135deg,var(--primary),var(--accent))', display: 'flex', alignItems: 'center', justifyContent: 'center' },
  title: { margin: 0, fontSize: 18, fontWeight: 700, color: 'var(--text)' },
  modeRow: { display: 'flex', gap: 6, marginBottom: 14 },
  modeBtn: { flex: 1, padding: '6px 0', background: 'rgba(255,255,255,0.04)', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 8, color: 'rgba(232,230,225,0.4)', fontSize: 12, cursor: 'pointer', fontWeight: 500 },
  modeBtnActive: { background: 'rgba(93,175,184,0.12)', borderColor: 'rgba(93,175,184,0.3)', color: 'var(--primary)' },
  input: { width: '100%', padding: '12px 14px', background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 10, color: 'var(--text)', fontSize: 14, outline: 'none', boxSizing: 'border-box', marginBottom: 12 },
  textarea: { width: '100%', padding: '12px 14px', background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: 10, color: 'var(--text)', fontSize: 14, outline: 'none', boxSizing: 'border-box', marginBottom: 12, resize: 'vertical', fontFamily: 'inherit' },
  saveBtn: { width: '100%', padding: '12px', background: 'linear-gradient(135deg,var(--primary),var(--accent))', border: 'none', borderRadius: 10, color: '#fff', fontSize: 14, fontWeight: 600, cursor: 'pointer' },
  result: { marginTop: 14, padding: '12px 14px', borderRadius: 10, border: '1px solid rgba(255,255,255,0.06)' },
  resultTitle: { margin: 0, fontSize: 13, fontWeight: 600, color: 'var(--text)', lineHeight: 1.4 },
  resultMeta: { margin: '4px 0 0', fontSize: 11, color: 'rgba(232,230,225,0.4)' },
  resultLink: { display: 'inline-block', marginTop: 8, fontSize: 12, color: 'rgba(93,175,184,0.9)', textDecoration: 'none' },
  footer: { display: 'flex', justifyContent: 'space-between', marginTop: 16, paddingTop: 12, borderTop: '1px solid rgba(255,255,255,0.06)' },
  footerLink: { color: 'rgba(93,175,184,0.7)', fontSize: 12, textDecoration: 'none' },
  help: { marginTop: 16 },
  helpSummary: { fontSize: 11, color: 'rgba(232,230,225,0.3)', cursor: 'pointer' },
  helpBody: { marginTop: 8, fontSize: 11, color: 'rgba(232,230,225,0.5)', lineHeight: 1.6 },
  helpCode: { display: 'block', background: 'rgba(255,255,255,0.04)', padding: 8, borderRadius: 6, fontSize: 10, wordBreak: 'break-all', marginTop: 4, color: 'var(--primary)' },
};

'use client';
import { useState, useEffect, useCallback } from 'react';

// ─── API helpers ─────────────────────────────────────────────────────────

const api = (path, opts) => fetch(path, opts).then(r => r.json());

async function fetchAgents() {
  return api('/api/portal-agents');
}

async function fetchAgentFiles(agentId) {
  return api(`/api/portal-agents?id=${agentId}`);
}

async function saveFile(agentId, filename, content, cnCache) {
  return api('/api/portal-save', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ agentId, filename, content, cnCache }),
  });
}

async function translateText(text, from, to) {
  return api('/api/portal-translate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, from, to }),
  });
}

async function fetchHistory(agentId) {
  return api(`/api/portal-history?agentId=${agentId}`);
}

// ─── Frontmatter utils ──────────────────────────────────────────────────

function splitFm(text) {
  const m = text.match(/^(---\n[\s\S]*?\n---)\n?([\s\S]*)$/);
  if (!m) return { fm: '', body: text };
  return { fm: m[1], body: m[2] };
}

// ─── Simple MD → HTML ───────────────────────────────────────────────────

function mdHtml(md) {
  const { body } = splitFm(md);
  return body
    .replace(/^### (.+)$/gm, '<h3 style="margin:12px 0 6px;font-size:14px">$1</h3>')
    .replace(/^## (.+)$/gm, '<h2 style="margin:16px 0 8px;font-size:16px">$1</h2>')
    .replace(/^# (.+)$/gm, '<h1 style="margin:20px 0 10px;font-size:20px">$1</h1>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.+?)\*/g, '<em>$1</em>')
    .replace(/`(.+?)`/g, '<code style="background:var(--bg-3);padding:1px 4px;border-radius:3px;font-size:12px">$1</code>')
    .replace(/^- (.+)$/gm, '<li style="margin-left:16px">$1</li>')
    .replace(/\n\n/g, '<br/><br/>')
    .replace(/\n/g, '<br/>');
}

// ─── File sort order ────────────────────────────────────────────────────

const ORDER = ['agents.md', 'identity.md', 'soul.md', 'user.md', 'memory.md', 'heartbeat.md', 'bootstrap.md'];
function fSort(a, b) {
  const ai = ORDER.indexOf(a.name ?? a.filename);
  const bi = ORDER.indexOf(b.name ?? b.filename);
  return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
}

// ─── Main Page ──────────────────────────────────────────────────────────

export default function PortalPage() {
  const [agents, setAgents] = useState([]);
  const [selected, setSelected] = useState(null);
  const [files, setFiles] = useState([]);
  const [editFile, setEditFile] = useState(null);
  const [tab, setTab] = useState('files');
  const [growth, setGrowth] = useState(null);

  // Load agents
  useEffect(() => { fetchAgents().then(setAgents).catch(console.error); }, []);

  // Load files when agent selected
  useEffect(() => {
    if (!selected) { setFiles([]); return; }
    fetchAgentFiles(selected.id).then(f => setFiles(f.sort(fSort))).catch(console.error);
  }, [selected]);

  // Load growth when tab changes
  useEffect(() => {
    if (tab === 'growth' && selected) {
      fetchHistory(selected.id).then(setGrowth).catch(console.error);
    }
  }, [tab, selected]);

  const core = agents.find(a => a.role === 'core');
  const subs = agents.filter(a => a.role !== 'core');
  const [isMobile, setIsMobile] = useState(false);
  useEffect(() => {
    const check = () => setIsMobile(window.innerWidth <= 700);
    check(); window.addEventListener('resize', check);
    return () => window.removeEventListener('resize', check);
  }, []);

  // Mobile: show agent list OR content, not both
  const showList = !isMobile || !selected;
  const showContent = !isMobile || !!selected;

  return (
    <div style={{ display: 'flex', height: '100vh', background: 'var(--bg-0)', color: 'var(--text)', fontFamily: 'var(--font-body)' }}>
      {/* Left: Agent list */}
      {showList && <div style={{ width: isMobile ? '100%' : 320, borderRight: isMobile ? 'none' : '1px solid var(--bg-3)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <div style={{ padding: '16px', borderBottom: '1px solid var(--bg-3)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            {/* 2026-05-16 — Unified house icon (design doc 27). Same SVG path
                used by lib.js's I.Home and knowledge/page.js's local I.Home,
                kept inline here so portal/page.js stays free of cross-page
                imports from components/lib.js (a stance worth preserving). */}
            <a href="/" style={{ color: 'var(--text-dim)', textDecoration: 'none', display: 'flex', alignItems: 'center', padding: '4px', borderRadius: 6, transition: 'color 0.15s' }} title="主页" aria-label="主页">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>
                <polyline points="9 22 9 12 15 12 15 22"/>
              </svg>
            </a>
            <div>
              <h1 style={{ fontSize: 18, fontWeight: 700, margin: 0 }}>OSBORN Portal</h1>
              <p style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>{agents.length} agents</p>
            </div>
          </div>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: 8 }}>
          {/* Core agent */}
          {core && (
            <button onClick={() => { setSelected(core); setTab('files'); }}
              style={{
                width: '100%', textAlign: 'left', padding: 12, marginBottom: 8, cursor: 'pointer',
                background: selected?.id === core.id ? 'var(--bg-3)' : `linear-gradient(135deg, ${core.color}08, ${core.color}12)`,
                border: `1px solid ${selected?.id === core.id ? core.color + '60' : core.color + '25'}`,
                borderRadius: 10, transition: 'all 0.15s', color: 'var(--text)',
              }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <img src="/avatars/osborn.png" alt="OSBORN" style={{ width: 48, height: 48, borderRadius: 12, border: `2px solid ${core.color}50`, objectFit: 'cover' }} />
                <div>
                  <div style={{ fontWeight: 700, fontSize: 16 }}>{core.name}</div>
                  <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>核心人格 · {core.files?.length || 0} files</div>
                </div>
              </div>
            </button>
          )}

          <div style={{ fontSize: 11, color: 'var(--text-muted)', padding: '8px 4px', marginTop: 4 }}>Sub-Agents</div>
          {subs.map(a => (
            <button key={a.id} onClick={() => { setSelected(a); setTab('files'); }}
              style={{
                width: '100%', textAlign: 'left', padding: '10px 12px', marginBottom: 4, cursor: 'pointer',
                background: selected?.id === a.id ? 'var(--bg-3)' : 'transparent',
                border: `1px solid ${selected?.id === a.id ? 'var(--bg-4)' : 'transparent'}`,
                borderRadius: 8, transition: 'all 0.15s', color: 'var(--text)',
              }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: 18, width: 32, height: 32, display: 'flex', alignItems: 'center', justifyContent: 'center', background: a.color + '15', borderRadius: 8 }}>{a.icon}</span>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>{a.name}</div>
                  <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>{a.files?.length || 0} files</div>
                </div>
              </div>
            </button>
          ))}
        </div>
      </div>}

      {/* Right: Content area */}
      {showContent && <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        {!selected ? (
          !isMobile ? <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-dim)' }}>
            <div style={{ textAlign: 'center' }}>
              <div style={{ fontSize: 48, marginBottom: 16 }}>🌊</div>
              <div style={{ fontSize: 14 }}>选择一个 Agent 开始编辑</div>
            </div>
          </div> : null
        ) : (
          <>
            {/* Agent header */}
            <div style={{ padding: '16px 20px', borderBottom: '1px solid var(--bg-3)', display: 'flex', alignItems: 'center', gap: 12 }}>
              {isMobile && (
                <button onClick={() => setSelected(null)} style={{ color: 'var(--text-dim)', background: 'none', border: 'none', fontSize: 18, cursor: 'pointer', padding: '4px' }}>←</button>
              )}
              {selected.id === 'osborn' ? (
                <img src="/avatars/osborn.png" alt="OSBORN" style={{ width: 36, height: 36, borderRadius: 10, objectFit: 'cover' }} />
              ) : (
                <span style={{ fontSize: 24 }}>{selected.icon}</span>
              )}
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 700, fontSize: 16 }}>{selected.name}</div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{selected.description}</div>
              </div>
            </div>

            {/* Tabs */}
            <div style={{ display: 'flex', borderBottom: '1px solid var(--bg-3)' }}>
              {['files', 'growth'].map(t => (
                <button key={t} onClick={() => setTab(t)} style={{
                  padding: '10px 20px', fontSize: 12, cursor: 'pointer',
                  color: tab === t ? 'var(--text)' : 'var(--text-muted)', background: 'transparent', border: 'none',
                  borderBottom: tab === t ? '2px solid var(--primary)' : '2px solid transparent',
                }}>{{ files: '文件', growth: '成长' }[t]}</button>
              ))}
            </div>

            {/* Tab content */}
            <div style={{ flex: 1, overflowY: 'auto', padding: 16 }}>
              {tab === 'files' && files.map(f => (
                <button key={f.filename} onClick={() => setEditFile(f)} style={{
                  width: '100%', textAlign: 'left', padding: '10px 14px', marginBottom: 4,
                  background: 'transparent', border: '1px solid var(--bg-3)', borderRadius: 8, cursor: 'pointer',
                  color: 'var(--text)', transition: 'background 0.1s',
                }}
                  onMouseEnter={e => e.currentTarget.style.background = 'var(--bg-3)'}
                  onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span>📝</span>
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: 13 }}>{f.filename}</span>
                    <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--text-dim)' }}>编辑 →</span>
                  </div>
                </button>
              ))}

              {tab === 'growth' && (
                !growth ? <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>加载中...</div> :
                growth.entries.length === 0 ? <div style={{ color: 'var(--text-muted)', fontSize: 12, textAlign: 'center', padding: 40 }}>全新 agent，暂无成长记录</div> :
                <>
                  <div style={{ display: 'flex', gap: 16, marginBottom: 16, fontSize: 12, color: 'var(--text-muted)' }}>
                    <span>诞生 <strong style={{ color: 'var(--text)' }}>{growth.age}</strong> 天</span>
                    <span>成长 <strong style={{ color: 'var(--text)' }}>{growth.totalEdits}</strong> 次</span>
                  </div>
                  {growth.entries.map(e => (
                    <div key={e.id} style={{ padding: '8px 0', borderBottom: '1px solid var(--bg-3)', display: 'flex', gap: 10 }}>
                      <div style={{ width: 2, background: selected.color + '40', position: 'relative', flexShrink: 0 }}>
                        <div style={{ width: 8, height: 8, borderRadius: '50%', background: selected.color, position: 'absolute', top: 4, left: -3 }} />
                      </div>
                      <div>
                        <div style={{ fontSize: 12, color: 'var(--text)' }}>{e.summary}</div>
                        <div style={{ fontSize: 11, color: 'var(--text-dim)', marginTop: 3 }}>{new Date(e.date).toLocaleString('zh-CN')}</div>
                      </div>
                    </div>
                  ))}
                </>
              )}
            </div>
          </>
        )}
      </div>}

      {/* Bilingual Editor Modal */}
      {editFile && (
        <BilingualModal
          agentId={selected.id}
          agentName={selected.name}
          file={editFile}
          onClose={() => setEditFile(null)}
          onSaved={() => fetchAgentFiles(selected.id).then(f => setFiles(f.sort(fSort)))}
        />
      )}
    </div>
  );
}

// ─── Bilingual Editor Modal ─────────────────────────────────────────────

function BilingualModal({ agentId, agentName, file, onClose, onSaved }) {
  const [en, setEn] = useState(file.content || '');
  const [cn, setCn] = useState(file.cn_cache || '');
  const [active, setActive] = useState('cn');
  const [translating, setTranslating] = useState(false);
  const [translateErr, setTranslateErr] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [preview, setPreview] = useState(false);
  const original = file.content || '';

  // CN→EN: translate Chinese to English
  const translateCnToEn = async () => {
    const { fm } = splitFm(en);
    const { body } = splitFm(cn);
    if (!body.trim()) return;
    setTranslating(true); setTranslateErr('');
    try {
      const r = await translateText(body, 'zh', 'en');
      if (r.error) { setTranslateErr(r.error); return; }
      if (r.translated) setEn(fm ? fm + '\n' + r.translated : r.translated);
    } catch (err) { setTranslateErr(String(err)); }
    finally { setTranslating(false); }
  };

  // EN→CN: translate English to Chinese
  const translateEnToCn = async () => {
    const { fm, body } = splitFm(en);
    if (!body.trim()) return;
    setTranslating(true); setTranslateErr('');
    try {
      const r = await translateText(body, 'en', 'zh');
      if (r.error) { setTranslateErr(r.error); return; }
      if (r.translated) setCn(fm ? fm + '\n' + r.translated : r.translated);
    } catch (err) { setTranslateErr(String(err)); }
    finally { setTranslating(false); }
  };

  // Auto-translate: on initial open if no CN cache
  useEffect(() => {
    if (!cn && en) {
      const { body } = splitFm(en);
      if (body.trim()) translateEnToCn();
    }
  }, []);

  // Auto-translate: on blur after editing
  const handleBlur = (pane) => {
    if (translating) return;
    if (pane === 'cn' && active === 'cn') translateCnToEn();
    if (pane === 'en' && active === 'en') translateEnToCn();
  };

  const doSave = async () => {
    setSaving(true);
    try {
      await saveFile(agentId, file.filename, en, cn);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
      onSaved?.();
    } catch (err) { console.error(err); }
    finally { setSaving(false); }
  };

  const handleKey = (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); doSave(); }
    if (e.key === 'Escape') onClose();
  };

  const isDirty = en !== original;

  const txStyle = (pane) => ({
    flex: 1, padding: 16, fontFamily: 'var(--font-mono)', fontSize: 13, lineHeight: 1.7,
    color: 'var(--text)', resize: 'none', background: 'transparent', border: 'none', outline: 'none',
    opacity: active === pane ? 1 : 0.6, cursor: active === pane ? 'text' : 'pointer',
    overflowY: 'auto',
  });

  const btnStyle = (disabled) => ({
    padding: '3px 10px', fontSize: 11, borderRadius: 6, cursor: disabled ? 'default' : 'pointer',
    background: disabled ? 'var(--bg-3)' : 'var(--primary)', color: disabled ? 'var(--text-dim)' : 'var(--text)',
    border: 'none', fontWeight: 500, whiteSpace: 'nowrap',
  });

  return (
    <div onClick={onClose} style={{
      position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', zIndex: 900,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
    }}>
      <div onClick={e => e.stopPropagation()} style={{
        width: '92vw', maxWidth: 1200, height: '80vh',
        background: 'var(--bg-0)', border: '1px solid var(--bg-4)', borderRadius: 12,
        display: 'flex', flexDirection: 'column', overflow: 'hidden',
        boxShadow: '0 24px 64px rgba(0,0,0,0.8)',
      }}>
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', padding: '10px 16px', borderBottom: '1px solid var(--bg-3)', gap: 8 }}>
          <div style={{ flex: 1 }}>
            <span style={{ fontSize: 13, fontWeight: 600 }}>{agentName} / {file.filename}</span>
          </div>
          {translating && <span style={{ fontSize: 11, color: 'var(--primary)', padding: '2px 8px', background: 'var(--primary-glow)', borderRadius: 12 }}>翻译中...</span>}
          {translateErr && <span style={{ fontSize: 11, color: 'var(--red)', padding: '2px 8px', background: 'rgba(248,113,113,0.12)', borderRadius: 12 }} title={translateErr}>翻译失败</span>}
          {isDirty && <span style={{ fontSize: 11, color: 'var(--yellow)', padding: '2px 8px', background: 'var(--accent-dim)', borderRadius: 12 }}>未保存</span>}
          {saved && <span style={{ fontSize: 11, color: 'var(--green)', padding: '2px 8px', background: 'rgba(74,222,128,0.12)', borderRadius: 12 }}>已保存 ✓</span>}

          <button onClick={() => setPreview(p => !p)} style={{
            padding: '5px 12px', fontSize: 12, borderRadius: 6, cursor: 'pointer',
            background: preview ? 'var(--primary)' : 'var(--bg-3)', color: preview ? '#fff' : 'var(--text-muted)',
            border: '1px solid var(--bg-4)',
          }}>{preview ? '编辑' : '预览'}</button>

          <button onClick={doSave} disabled={saving || !isDirty} style={{
            padding: '5px 12px', fontSize: 12, borderRadius: 6, cursor: 'pointer',
            background: isDirty ? 'var(--primary)' : 'var(--bg-3)', color: isDirty ? '#fff' : 'var(--text-dim)',
            border: 'none',
          }}>{saving ? '保存中...' : '保存'}</button>

          <button onClick={onClose} style={{ color: 'var(--text-muted)', fontSize: 16, cursor: 'pointer', background: 'none', border: 'none', padding: '0 4px' }}>✕</button>
        </div>

        {/* Dual panes */}
        <div style={{ flex: 1, display: 'flex', minHeight: 0 }}>
          {/* EN pane */}
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', borderRight: '1px solid var(--bg-3)' }} onClick={() => setActive('en')}>
            <div style={{ padding: '6px 16px', fontSize: 11, fontWeight: 600, color: active === 'en' ? 'var(--text)' : 'var(--text-dim)', background: active === 'en' ? 'var(--bg-3)' : 'transparent', borderBottom: '1px solid var(--bg-3)', display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: active === 'en' ? 'var(--primary)' : 'var(--bg-4)' }} />
              English {active !== 'en' && '(点击编辑)'}
              <span style={{ flex: 1 }} />
              <button onClick={(e) => { e.stopPropagation(); translateEnToCn(); }} disabled={translating} style={btnStyle(translating)}>
                EN → 中文
              </button>
            </div>
            {preview ? (
              <div style={{ flex: 1, padding: 16, fontSize: 13, lineHeight: 1.7, overflowY: 'auto', color: 'var(--text)' }} dangerouslySetInnerHTML={{ __html: mdHtml(en) }} />
            ) : (
              <textarea value={en} onChange={e => { if (active === 'en') setEn(e.target.value); }} onBlur={() => handleBlur('en')} onKeyDown={handleKey} readOnly={active !== 'en'} style={txStyle('en')} spellCheck={false} />
            )}
          </div>

          {/* CN pane */}
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column' }} onClick={() => setActive('cn')}>
            <div style={{ padding: '6px 16px', fontSize: 11, fontWeight: 600, color: active === 'cn' ? 'var(--text)' : 'var(--text-dim)', background: active === 'cn' ? 'var(--bg-3)' : 'transparent', borderBottom: '1px solid var(--bg-3)', display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ width: 6, height: 6, borderRadius: '50%', background: active === 'cn' ? 'var(--primary)' : 'var(--bg-4)' }} />
              中文 {active !== 'cn' && '(点击编辑)'}
              <span style={{ flex: 1 }} />
              <button onClick={(e) => { e.stopPropagation(); translateCnToEn(); }} disabled={translating} style={btnStyle(translating)}>
                中文 → EN
              </button>
            </div>
            {preview ? (
              <div style={{ flex: 1, padding: 16, fontSize: 13, lineHeight: 1.7, overflowY: 'auto', color: 'var(--text)' }} dangerouslySetInnerHTML={{ __html: mdHtml(cn) }} />
            ) : (
              <textarea value={cn} onChange={e => { if (active === 'cn') setCn(e.target.value); }} onBlur={() => handleBlur('cn')} onKeyDown={handleKey} readOnly={active !== 'cn'} style={txStyle('cn')} spellCheck={false} />
            )}
          </div>
        </div>

        {/* Status bar */}
        <div style={{ padding: '6px 16px', borderTop: '1px solid var(--bg-3)', display: 'flex', gap: 16, color: 'var(--text-dim)', fontSize: 11 }}>
          <span><kbd style={{ fontFamily: 'var(--font-mono)' }}>⌘S</kbd> 保存</span>
          <span><kbd style={{ fontFamily: 'var(--font-mono)' }}>esc</kbd> 关闭</span>
          <span style={{ marginLeft: 'auto' }}>EN: {en.split('\n').length} 行 | CN: {cn.split('\n').length} 行</span>
        </div>
      </div>
    </div>
  );
}

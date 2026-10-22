'use client';
// components/settings/ClipperTokens.jsx — personal clipper credentials (second-user design §3.3,
// plan P0-c). Two states:
//   1. issuing: "生成新的剪藏凭据" → POST /api/settings/clipper-tokens → the plaintext token, the
//      bookmarklet and the extension configuration are shown ONCE, in that response. Leaving the
//      page (or reloading) never shows them again: the server keeps only sha256(token).
//   2. listing: every later visit shows metadata only (label, created, last used) with a 吊销 button.
// No bearer of any kind is embedded in the page: the API is called with the session cookie.
import { useCallback, useEffect, useRef, useState } from 'react';

const API = '/api/settings/clipper-tokens';

// Per-kind copy (phase 2 §3.2). `clipper` keeps the original page text; `ima_connector` is the token a
// connector machine (the owner's Mac for a second user, §9.3) uses to import one user's IMA articles.
const KINDS = {
  clipper: {
    issuedTitle: '新的剪藏凭据（只显示这一次）', issueTitle: '生成新的剪藏凭据', empty: '还没有剪藏凭据。',
    intro: '每个凭据只属于你的账号、只能剪藏；服务器只保存它的哈希。书签和扩展各用一个凭据，方便单独吊销。',
    limit: '剪藏凭据已达上限（10 个）。请先吊销不再使用的凭据。', placeholder: '标签（可选，如“MacBook Chrome”）',
  },
  ima_connector: {
    issuedTitle: '新的 IMA 连接器令牌（只显示这一次）', issueTitle: '生成新的 IMA 连接器令牌', empty: '还没有 IMA 连接器令牌。',
    intro: '这个令牌交给运行连接器的机器：它只能把你的 IMA 文章导入你自己的账号，不能做别的事；服务器只保存它的哈希。第二位用户的令牌交给运行连接器的 Mac（由 A 安装），可随时吊销。',
    limit: 'IMA 连接器令牌已达上限（10 个）。请先吊销不再使用的令牌。', placeholder: '标签（可选，如“Mac mini IMA”）',
  },
};

/** The bookmarklet that loads /clipper.js with a personal clipper token (never INBOX_TOKEN). */
export function buildBookmarklet(appUrl, token) {
  const origin = String(appUrl || '').replace(/\/$/, '');
  return (
    "javascript:(function(){window.__OSBORN_TOKEN__='" + token +
    "';var s=document.createElement('script');s.src='" + origin +
    "/clipper.js?'+Date.now();document.documentElement.appendChild(s);})();"
  );
}

export async function clipperTokensRequest(url, options = {}) {
  let response;
  try { response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', ...options }); }
  catch (error) { if (error.name === 'AbortError') throw error; throw new Error('NETWORK_ERROR'); }
  let data;
  try { data = await response.json(); } catch { throw Object.assign(new Error('TEMPORARILY_UNAVAILABLE'), { status: response.status }); }
  if (!response.ok) throw Object.assign(new Error(data?.error?.code || 'TEMPORARILY_UNAVAILABLE'), { status: response.status });
  return data;
}

function errorText(code, kind = 'clipper') {
  if (code === 'TOKEN_LIMIT') return KINDS[kind].limit;
  if (code === 'UNAUTHORIZED' || code === 'PRINCIPAL_MISMATCH') return '登录状态已变化，请重新加载本页。';
  if (code === 'NETWORK_ERROR') return '网络连接失败，操作结果尚未确认。请重新加载核对。';
  return '请求未完成，请重新加载后再试。';
}

const when = (value) => (value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '从未使用');

const S = {
  section: { background: 'var(--glass, rgba(255,255,255,0.04))', border: '1px solid var(--border-glow, rgba(255,255,255,0.08))', borderRadius: 12, padding: '18px 20px', marginBottom: 16 },
  h2: { margin: '0 0 12px', fontSize: 15, fontWeight: 700 },
  muted: { color: 'var(--text-dim, #888)', fontSize: 13 },
  input: { padding: '8px 10px', borderRadius: 8, border: '1px solid rgba(255,255,255,0.15)', background: 'rgba(255,255,255,0.06)', color: 'inherit', fontSize: 14, minWidth: 220 },
  primary: { padding: '9px 16px', background: '#2c3e50', color: '#fff', border: 'none', borderRadius: 8, cursor: 'pointer', fontSize: 14 },
  danger: { padding: '6px 12px', background: 'transparent', color: '#c0392b', border: '1px solid #c0392b', borderRadius: 8, cursor: 'pointer', fontSize: 13 },
  code: { width: '100%', fontFamily: 'monospace', fontSize: 12, marginTop: 6, padding: 8, borderRadius: 8, boxSizing: 'border-box' },
  row: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: '10px 0', borderBottom: '1px solid rgba(255,255,255,0.06)' },
  warn: { background: 'rgba(232,169,62,0.12)', border: '1px solid rgba(232,169,62,0.4)', borderRadius: 8, padding: '10px 12px', fontSize: 13, margin: '12px 0' },
};

export default function ClipperTokens({ principal, appUrl: initialAppUrl = '', kind = 'clipper', request = clipperTokensRequest }) {
  const copy = KINDS[kind] ?? KINDS.clipper;
  const isIma = kind === 'ima_connector';
  const listUrl = isIma ? `${API}?kind=ima_connector` : API;
  const [tokens, setTokens] = useState(null);
  const [appUrl, setAppUrl] = useState(initialAppUrl);
  const [label, setLabel] = useState('');
  const [issued, setIssued] = useState(null); // shown once, in this render only
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const alive = useRef(true);

  const load = useCallback(async () => {
    try {
      const data = await request(listUrl);
      if (!alive.current) return;
      if (data?.principal !== principal) { setTokens(null); setError('PRINCIPAL_MISMATCH'); return; }
      setTokens(data.tokens ?? []);
      if (data.app_url) setAppUrl(data.app_url);
    } catch (err) { if (alive.current) setError(err.message); }
  }, [principal, request, listUrl]);

  useEffect(() => { alive.current = true; load(); return () => { alive.current = false; }; }, [load]);

  const headers = { 'Content-Type': 'application/json', 'X-PA-Expected-Principal': principal };

  async function issue(event) {
    event.preventDefault();
    setBusy(true); setError(null);
    try {
      const data = await request(API, { method: 'POST', headers, body: JSON.stringify({ label: label.trim() || null, ...(isIma ? { kind } : {}) }) });
      if (!alive.current) return;
      if (data?.principal !== principal || !data?.issued?.token) { setError('PRINCIPAL_MISMATCH'); return; }
      setIssued(data.issued); setLabel('');
      if (data.app_url) setAppUrl(data.app_url);
      await load();
    } catch (err) { if (alive.current) setError(err.message); }
    finally { if (alive.current) setBusy(false); }
  }

  async function revoke(id) {
    setBusy(true); setError(null);
    try {
      await request(API, { method: 'DELETE', headers, body: JSON.stringify({ id }) });
      if (!alive.current) return;
      if (issued?.id === id) setIssued(null);
      await load();
    } catch (err) { if (alive.current) setError(err.message); }
    finally { if (alive.current) setBusy(false); }
  }

  const bookmarklet = issued && !isIma ? buildBookmarklet(appUrl, issued.token) : '';
  // React refuses `javascript:` hrefs set through props; a draggable bookmarklet needs the DOM attribute.
  const linkRef = useRef(null);
  useEffect(() => { if (linkRef.current) linkRef.current.setAttribute('href', bookmarklet || '#'); }, [bookmarklet]);

  return (
    <div>
      {error && <p role="alert" style={{ color: '#e85d5d', fontSize: 13 }}>{errorText(error, kind)}</p>}

      {issued && (
        <section style={S.section} aria-label="新凭据">
          <h2 style={S.h2}>{copy.issuedTitle}</h2>
          <div style={S.warn}>{isIma ? '离开或刷新本页后不再显示。请现在就把令牌交给运行连接器的机器；丢失后只能重新生成。' : '离开或刷新本页后不再显示。请现在就把书签拖到书签栏，或把凭据填入扩展设置；丢失后只能重新生成。'}</div>
          <p style={S.muted}>标签：{issued.label || '（无）'} · 创建于 {when(issued.created_at)}</p>
          {isIma ? (
            <>
              <p style={S.muted}>API URL（连接器的 --endpoint 站点地址）</p>
              <input readOnly value={appUrl} style={{ ...S.code, marginTop: 0 }} aria-label="API URL" />
              <p style={S.muted}>令牌（写入连接器的令牌文件，权限 0600）</p>
              <input readOnly value={issued.token} style={{ ...S.code, marginTop: 0 }} aria-label="IMA 连接器令牌" />
            </>
          ) : (
            <>
          <p>
            <a ref={linkRef} data-bookmarklet="" onClick={(e) => e.preventDefault()} title="拖到书签栏"
              style={{ display: 'inline-block', padding: '10px 16px', background: '#2c3e50', color: '#fff', borderRadius: 8, textDecoration: 'none', cursor: 'grab' }}>
              📌 保存到 OSBORN PA（拖到书签栏）
            </a>
          </p>
          <details>
            <summary>手动复制书签 URL</summary>
            <textarea readOnly value={bookmarklet} style={{ ...S.code, height: 120 }} aria-label="书签 URL" />
          </details>
          <details style={{ marginTop: 8 }}>
            <summary>Chrome / Safari 扩展设置</summary>
            <p style={S.muted}>API URL（扩展自己会补上 /api/knowledge-save，只填站点地址）</p>
            <input readOnly value={appUrl} style={{ ...S.code, marginTop: 0 }} aria-label="API URL" />
            <p style={S.muted}>凭据（填入扩展“API Token”）</p>
            <input readOnly value={issued.token} style={{ ...S.code, marginTop: 0 }} aria-label="剪藏凭据" />
          </details>
            </>
          )}
        </section>
      )}

      <section style={S.section} aria-label="生成凭据">
        <h2 style={S.h2}>{copy.issueTitle}</h2>
        <p style={S.muted}>{copy.intro}</p>
        <form onSubmit={issue} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} placeholder={copy.placeholder} style={S.input} aria-label="标签" />
          <button type="submit" disabled={busy} style={{ ...S.primary, opacity: busy ? 0.6 : 1 }}>{copy.issueTitle}</button>
        </form>
      </section>

      <section style={S.section} aria-label="现有凭据">
        <h2 style={S.h2}>现有凭据</h2>
        {tokens === null && !error && <p style={S.muted}>加载中…</p>}
        {tokens?.length === 0 && <p style={S.muted}>{copy.empty}</p>}
        {tokens?.map((token) => (
          <div key={token.id} style={S.row} data-token-id={token.id}>
            <div>
              <div style={{ fontWeight: 600 }}>{token.label || '（无标签）'}</div>
              <div style={S.muted}>创建于 {when(token.created_at)} · 最近使用：{when(token.last_used_at)}</div>
            </div>
            <button type="button" disabled={busy} onClick={() => revoke(token.id)} style={S.danger}>吊销</button>
          </div>
        ))}
        <p style={{ ...S.muted, marginTop: 12 }}>这里只显示元数据；要重新拿到书签或扩展凭据，必须再生成一次（旧的可同时吊销）。</p>
      </section>
    </div>
  );
}

'use client';
// components/settings/AgentTokens.jsx — personal agent-gateway tokens (agent gateway spec §3.1 / §5, package G-a).
// Same two states as ClipperTokens:
//   1. issuing: pick scopes (default: knowledge:read only), a validity and a label → POST
//      /api/settings/clipper-tokens {kind:'agent', scopes, expires_in_days}; the plaintext and the three install snippets
//      are shown ONCE, in that response. The snippets carry a placeholder, never the token.
//   2. listing: label, scopes, expiry, last use, calls in the last 7 days, and a 吊销 button.
// No bearer of any kind is embedded in the page: the API is called with the session cookie.
import { useCallback, useEffect, useRef, useState } from 'react';
import { clipperTokensRequest } from './ClipperTokens.jsx';

const API = '/api/settings/clipper-tokens';
const LIST_URL = `${API}?kind=agent`;
export const INSTALL_TOKEN_PLACEHOLDER = '<YOUR_TOKEN>';

// Mirrors AGENT_SCOPES (app/api/lib/auth/api-token.js) in display order; the database CHECK is the authority.
const SCOPES = [
  { id: 'knowledge:read', label: '读取知识库', hint: '搜索你已保存的内容' },
  { id: 'knowledge:capture', label: '保存网页或文本到知识库', hint: '需要管理员已为你开通“知识剪藏”功能' },
  { id: 'life:read', label: '读取目标、日程与今日优先级', hint: '只读' },
  { id: 'life:write', label: '创建和修改目标、安排日程', hint: '创建目标、放进日历、移动事件、标记完成' },
];
const EXPIRY_DAYS = [1, 7, 30, 90];
const DEFAULT_DAYS = 30;

/** The three install snippets (spec §6). The token never appears in them: it reaches the client through PA_AGENT_TOKEN. */
export function installSnippets(appUrl) {
  const url = `${String(appUrl || '').replace(/\/$/, '')}/api/mcp`;
  return {
    'claude-code': JSON.stringify({ mcpServers: { 'osborn-pa': { type: 'http', url, headers: { Authorization: 'Bearer ${PA_AGENT_TOKEN}' } } } }, null, 2),
    codex: `[mcp_servers.osborn_pa]\nurl = "${url}"\nbearer_token_env_var = "PA_AGENT_TOKEN"`,
    stdio: JSON.stringify({ command: 'npx', args: ['-y', '@osborn-pa/mcp'], env: { PA_AGENT_TOKEN: INSTALL_TOKEN_PLACEHOLDER } }, null, 2),
  };
}
const SNIPPET_TITLES = { 'claude-code': 'Claude Code（.mcp.json）', codex: 'Codex CLI（~/.codex/config.toml）', stdio: '其他支持 stdio MCP 的客户端（Cursor 等）' };

function errorText(code) {
  if (code === 'TOKEN_LIMIT') return 'Agent 令牌已达上限（10 个有效令牌）。请先吊销不再使用的令牌。';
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
  pre: { margin: '6px 0 0', padding: 10, borderRadius: 8, background: 'rgba(255,255,255,0.05)', fontFamily: 'monospace', fontSize: 12, overflowX: 'auto', whiteSpace: 'pre' },
  row: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: '10px 0', borderBottom: '1px solid rgba(255,255,255,0.06)' },
  warn: { background: 'rgba(232,169,62,0.12)', border: '1px solid rgba(232,169,62,0.4)', borderRadius: 8, padding: '10px 12px', fontSize: 13, margin: '12px 0' },
  chip: { display: 'inline-block', marginRight: 6, padding: '1px 8px', borderRadius: 999, border: '1px solid rgba(255,255,255,0.18)', fontSize: 11, fontFamily: 'monospace' },
  expired: { color: '#e85d5d', fontWeight: 600 },
};

export default function AgentTokens({ principal, appUrl: initialAppUrl = '', request = clipperTokensRequest, now = () => Date.now() }) {
  const [tokens, setTokens] = useState(null);
  const [appUrl, setAppUrl] = useState(initialAppUrl);
  const [label, setLabel] = useState('');
  const [scopes, setScopes] = useState(() => new Set(['knowledge:read']));
  const [days, setDays] = useState(DEFAULT_DAYS);
  const [issued, setIssued] = useState(null); // shown once, in this render only
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const alive = useRef(true);

  const load = useCallback(async () => {
    try {
      const data = await request(LIST_URL);
      if (!alive.current) return;
      if (data?.principal !== principal) { setTokens(null); setError('PRINCIPAL_MISMATCH'); return; }
      setTokens(data.tokens ?? []);
      if (data.app_url) setAppUrl(data.app_url);
    } catch (err) { if (alive.current) setError(err.message); }
  }, [principal, request]);

  useEffect(() => { alive.current = true; load(); return () => { alive.current = false; }; }, [load]);

  const headers = { 'Content-Type': 'application/json', 'X-PA-Expected-Principal': principal };
  const chosen = SCOPES.map((scope) => scope.id).filter((id) => scopes.has(id));

  function toggle(id) {
    setScopes((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  }

  async function issue(event) {
    event.preventDefault();
    if (chosen.length === 0) return;
    setBusy(true); setError(null);
    try {
      const data = await request(API, { method: 'POST', headers, body: JSON.stringify({ kind: 'agent', label: label.trim() || null, scopes: chosen, expires_in_days: Number(days) }) });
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

  const snippets = issued ? installSnippets(appUrl) : null;

  return (
    <div>
      {error && <p role="alert" style={{ color: '#e85d5d', fontSize: 13 }}>{errorText(error)}</p>}

      {issued && (
        <section style={S.section} aria-label="新令牌">
          <h2 style={S.h2}>新的 Agent 令牌（只显示这一次）</h2>
          <div style={S.warn}>离开或刷新本页后不再显示。请现在就把令牌放进你的 Agent 客户端的环境变量 PA_AGENT_TOKEN；丢失后只能重新生成。</div>
          <p style={S.muted}>标签：{issued.label || '（无）'} · 权限：{(issued.scopes || []).join('、') || '—'} · 到期：{when(issued.expires_at)}</p>
          <p style={S.muted}>令牌（填入环境变量 PA_AGENT_TOKEN，不要提交到仓库）</p>
          <input readOnly value={issued.token} style={{ ...S.code, marginTop: 0 }} aria-label="Agent 令牌" />
          <p style={{ ...S.muted, marginTop: 12 }}>安装片段里的令牌位置只是占位，请使用上面的令牌。</p>
          {Object.entries(snippets).map(([key, text]) => (
            <details key={key} style={{ marginTop: 8 }} open={key === 'claude-code'}>
              <summary>{SNIPPET_TITLES[key]}</summary>
              <pre data-snippet={key} style={S.pre}>{text}</pre>
            </details>
          ))}
        </section>
      )}

      <section style={S.section} aria-label="生成令牌">
        <h2 style={S.h2}>生成新的 Agent 令牌</h2>
        <p style={S.muted}>让 Claude Code、Codex 等 Agent 以你的身份使用 PA。令牌只属于你的账号，权限只会比下面勾选的更小（还取决于管理员为你开通的功能），会按所选期限自动失效，可随时吊销；服务器只保存它的哈希。</p>
        <form onSubmit={issue} style={{ display: 'grid', gap: 10 }}>
          <fieldset style={{ border: 'none', padding: 0, margin: 0 }}>
            <legend style={{ ...S.muted, marginBottom: 6 }}>权限范围</legend>
            {SCOPES.map((scope) => (
              <label key={scope.id} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', padding: '4px 0', fontSize: 14 }}>
                <input type="checkbox" name="scope" value={scope.id} checked={scopes.has(scope.id)} onChange={() => toggle(scope.id)} style={{ marginTop: 3 }} />
                <span>{scope.label}<span style={{ ...S.muted, display: 'block' }}>{scope.id} · {scope.hint}</span></span>
              </label>
            ))}
          </fieldset>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} placeholder="标签（可选，如“Claude Code 笔记本”）" style={S.input} aria-label="标签" />
            <select value={days} onChange={(e) => setDays(e.target.value)} style={S.input} aria-label="有效期">
              {EXPIRY_DAYS.map((d) => <option key={d} value={d}>{d === 1 ? '1 天' : `${d} 天`}</option>)}
            </select>
            <button type="submit" disabled={busy || chosen.length === 0} style={{ ...S.primary, opacity: busy || chosen.length === 0 ? 0.6 : 1 }}>生成新的 Agent 令牌</button>
          </div>
        </form>
      </section>

      <section style={S.section} aria-label="现有令牌">
        <h2 style={S.h2}>现有令牌</h2>
        {tokens === null && !error && <p style={S.muted}>加载中…</p>}
        {tokens?.length === 0 && <p style={S.muted}>还没有 Agent 令牌。</p>}
        {tokens?.map((token) => {
          const expired = token.expires_at ? Date.parse(token.expires_at) <= now() : false;
          return (
            <div key={token.id} style={S.row} data-token-id={token.id}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600 }}>{token.label || '（无标签）'}</div>
                <div style={{ margin: '4px 0' }}>{(token.scopes || []).map((scope) => <span key={scope} style={S.chip}>{scope}</span>)}</div>
                <div style={S.muted}>
                  {expired ? <span style={S.expired}>已过期 · </span> : null}到期：{when(token.expires_at)} · 最近使用：{when(token.last_used_at)} · 近 7 天调用 {Number.isSafeInteger(token.calls_7d) ? `${token.calls_7d} 次` : '—'}
                </div>
              </div>
              <button type="button" disabled={busy} onClick={() => revoke(token.id)} style={S.danger}>吊销</button>
            </div>
          );
        })}
        <p style={{ ...S.muted, marginTop: 12 }}>这里只显示元数据；要重新拿到令牌，必须再生成一次（旧的可同时吊销）。</p>
      </section>
    </div>
  );
}

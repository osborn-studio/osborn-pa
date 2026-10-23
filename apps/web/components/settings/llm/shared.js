// Helpers shared by the /settings/llm components. No server-only imports: this runs in the browser.
// Transport failures and non-JSON responses (e.g. a gateway 504 page) become a retryable error.
export const api = async body => {
  try {
    const r = await fetch('/api/llm-config', { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  } catch { return { status: 0, body: { ok: false, code: 'NETWORK_ERROR' } }; }
};
export const CLASS_TEXT = { auth: '密钥被拒绝或无权限', bad_request: '请求被拒绝（模型名或参数）', rate_limited: '限流', server_error: '供应商服务错误', timeout: '超时', network: '网络错误', truncated: '输出被截断', invalid_output: '输出无效', refused: '模型拒答', config: '配置问题', aborted: '已取消' };
export const explain = code => (code === 'LLM_TEST_RATE_LIMITED' ? '本小时的测试调用次数已用完（每滚动 1 小时 60 次），稍后再试' : code === 'NETWORK_ERROR' ? '网络错误，请重试' : code === 'LLM_CONFIG_CONFLICT' ? '配置已被其他地方修改，请重新加载' : code === 'LLM_PROVIDER_NOT_CONFIGURED' ? '密钥未配置' : code);
// What to do next, by operation and sanitized HTTP status (TokenHub learnings design §6). `test` = a model row's
// real call, `list` = the card's connection test (GET /models). Never renders `undefined`.
export const actionFor = (op, status, { keyName } = {}) => {
  if (!Number.isInteger(status)) return null;
  if (status === 401 || status === 403) return keyName ? `密钥被拒绝：到 Vercel 项目 tidecalendar-web 更换 \`${keyName}\` 后重新部署` : '密钥被拒绝：到 Vercel 更换该供应商的密钥变量后重新部署';
  if (status === 402) return '供应商账户余额不足：先充值再测';
  if (status === 404) return op === 'list' ? '该供应商不提供模型列表接口：用内置建议或手动输入模型名' : '该账号没有这个模型：先"测试连接并刷新列表"，再从列表重新选择';
  if (status === 429) return op === 'list' ? '触发限流：等一分钟再试' : '触发限流：等一分钟再试；持续出现就降低并发或换一档模型';
  if (status === 408 || status >= 500) return op === 'list' ? '供应商服务异常：稍后再试' : '供应商服务异常：稍后再试；持续出现换回退模型';
  return null;
};
const httpStatusOf = code => (/^LLM_HTTP_(\d{3})$/.test(code || '') ? Number(code.slice(9)) : null);
const withAction = (summary, op, status, ctx) => { const a = actionFor(op, status, ctx); return a ? `${summary} → ${a}` : summary; };
// Failure summary for a test call: class in words plus the sanitized HTTP status plus the next step, never upstream text.
export const testFailure = (b, ctx = {}) => { const st = httpStatusOf(b.last_code); return withAction([CLASS_TEXT[b.class] || explain(b.code), st ? `HTTP ${st}` : null].filter(Boolean).join(' · '), 'test', st, ctx); };
// A model-list fetch failure, in words (design §3①): auth / unsupported / timeout / ... plus the next step.
export const listFailure = (b, ctx = {}) => {
  if (b.code === 'LLM_PROVIDER_NOT_CONFIGURED') return '密钥未配置';
  const st = httpStatusOf(b.code);
  return withAction([b.class === 'bad_request' && st === 404 ? '该供应商不支持列表接口' : CLASS_TEXT[b.class] || explain(b.code), st ? `HTTP ${st}` : null].filter(Boolean).join(' · '), 'list', st, ctx);
};
export const cny = v => (v == null ? '—' : `¥${(v / 1e6).toFixed(4)}`);
export const tokensK = n => (n == null ? '?' : n >= 1_000_000 ? `${Math.round(n / 1_000_000)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
// Prices are edited in yuan per million tokens and stored as integer micro-yuan per million tokens.
const PRICE_TEXT = /^(\d+(\.\d{0,6})?|\.\d{1,6})$/;
export const toMicro = text => (text === '' ? null : PRICE_TEXT.test(text) ? Math.round(parseFloat(text) * 1e6) : undefined);
export const fromMicro = v => (v == null ? '' : String(v / 1e6));
export const priced = m => m?.price?.input != null && m?.price?.output != null;
export const num = v => (v === '' ? null : Number(v));
// Structural equality with key order ignored, so a saved model and its edited-then-reverted draft compare equal.
const stable = v => (Array.isArray(v) ? v.map(stable) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, stable(v[k])])) : v);
export const same = (a, b) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));
export const diffPaths = (a, b, base = '') => (JSON.stringify(a) === JSON.stringify(b) ? [] : (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) || Array.isArray(b)) ? [base]
  : [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap(k => diffPaths(a[k], b[k], base ? `${base}.${k}` : k)));
export const box = { padding: 16, border: '1px solid var(--border, rgba(100,210,255,0.12))', borderRadius: 12, background: 'var(--bg-2, #111a2b)', marginBottom: 16, minWidth: 0 };
export const muted = { fontSize: 12, color: 'var(--text-muted, #8a97a8)' };
export const danger = { fontSize: 12, color: 'var(--danger, #ff6b6b)' };
export const row = { display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', minWidth: 0 };
export const field = { display: 'flex', flexDirection: 'column', gap: 2, fontSize: 11, color: 'var(--text-muted, #8a97a8)', minWidth: 0 };
export const minutesAgo = iso => { const ms = Date.now() - new Date(iso).getTime(); return Number.isFinite(ms) ? (ms < 60000 ? '刚刚' : `${Math.round(ms / 60000)} 分钟前`) : ''; };

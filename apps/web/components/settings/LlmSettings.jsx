'use client';
import React, { useEffect, useState } from 'react';
// Transport failures and non-JSON responses (e.g. a gateway 504 page) become a retryable error.
const api = async body => {
  try {
    const r = await fetch('/api/llm-config', { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  } catch { return { status: 0, body: { ok: false, code: 'NETWORK_ERROR' } }; }
};
const CLASS_TEXT = { auth: '密钥被拒绝或无权限', bad_request: '请求被拒绝（模型名或参数）', rate_limited: '限流', server_error: '供应商服务错误', timeout: '超时', network: '网络错误', truncated: '输出被截断', invalid_output: '输出无效', refused: '模型拒答', config: '配置问题', aborted: '已取消' };
// Failure summary for a test call: class in words plus the sanitized HTTP status, never upstream text.
const testFailure = b => [CLASS_TEXT[b.class] || explain(b.code), /^LLM_HTTP_(\d{3})$/.test(b.last_code || '') ? `HTTP ${b.last_code.slice(9)}` : null].filter(Boolean).join(' · ');
const explain = code => (code === 'NETWORK_ERROR' ? '网络错误，请重试' : code === 'LLM_CONFIG_CONFLICT' ? '配置已被其他地方修改，请重新加载' : code);
const box = { padding: 16, border: '1px solid var(--border, rgba(100,210,255,0.12))', borderRadius: 12, background: 'var(--bg-2, #111a2b)', marginBottom: 16 };
const cny = v => (v == null ? '—' : `¥${(v / 1e6).toFixed(4)}`);
const diff = (a, b, base = '') => (JSON.stringify(a) === JSON.stringify(b) ? [] : (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) || Array.isArray(b)) ? [base]
  : [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap(k => diff(a[k], b[k], base ? `${base}.${k}` : k)));
const newModel = (provider, name) => ({ provider, name, enabled: true, context_tokens: 128000, max_output_tokens: 8192, json_mode: false, json_needs_keyword: false, stream: false, expect_response_model: null, price: { version: 1, input: null, output: null } });
const num = v => (v === '' ? null : Number(v));
// Suggestions only; any model name the provider accepts can be typed.
const PRESETS = {
  deepseek: ['deepseek-chat', 'deepseek-reasoner'],
  dashscope_cn: ['qwen-flash', 'qwen-turbo', 'qwen-plus', 'qwen-max'],
  dashscope_intl: ['qwen-flash', 'qwen-turbo', 'qwen-plus', 'qwen-max'],
  dashscope_us: ['qwen-flash', 'qwen-turbo', 'qwen-plus'],
  openai: ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4.1'],
  gemini: ['gemini-2.0-flash', 'gemini-2.5-flash'],
};
// Prices are edited in yuan per million tokens and stored as integer micro-yuan per million tokens.
const PRICE_TEXT = /^(\d+(\.\d{0,6})?|\.\d{1,6})$/;
const toMicro = text => (text === '' ? null : PRICE_TEXT.test(text) ? Math.round(parseFloat(text) * 1e6) : undefined);
const fromMicro = v => (v == null ? '' : String(v / 1e6));
export default function LlmSettings() {
  const [state, setState] = useState(null), [draft, setDraft] = useState(null), [note, setNote] = useState('');
  const [message, setMessage] = useState(''), [details, setDetails] = useState([]), [tab, setTab] = useState('tasks');
  const [history, setHistory] = useState(null), [usage, setUsage] = useState(null), [tests, setTests] = useState({});
  const [addProvider, setAddProvider] = useState('dashscope_cn'), [addName, setAddName] = useState('');
  const [busy, setBusy] = useState(false), [priceText, setPriceText] = useState({});
  const load = async () => { const r = await api({ action: 'load' }); if (r.body.ok) { setState(r.body); setDraft(structuredClone(r.body.config)); setPriceText({}); } else setMessage(explain(r.body.code)); };
  useEffect(() => { load(); }, []);
  // A failed read is shown as a failure with retry, never as an empty history or zero spending.
  const [sideError, setSideError] = useState('');
  const loadSide = async which => {
    setSideError('');
    if (which === 'history') { setHistory(null); const r = await api({ action: 'history' }); if (r.body.ok) setHistory(r.body.versions); else setSideError(explain(r.body.code)); }
    if (which === 'usage') { setUsage(null); const r = await api({ action: 'usage', days: 7 }); if (r.body.ok) setUsage(r.body); else setSideError(explain(r.body.code)); }
  };
  useEffect(() => { if (tab === 'history' || tab === 'usage') loadSide(tab); }, [tab]);
  if (!state || !draft) return <main style={{ padding: 24 }}>{message ? <>{message} <button onClick={() => { setMessage(''); load(); }}>重试</button></> : '加载中…'}</main>;
  const modelIds = Object.keys(draft.models).filter(id => draft.models[id].enabled);
  const setTask = (name, patch) => setDraft(d => ({ ...d, tasks: { ...d.tasks, [name]: { ...d.tasks[name], ...patch } } }));
  const setModel = (id, patch) => setDraft(d => ({ ...d, models: { ...d.models, [id]: { ...d.models[id], ...patch } } }));
  // Editing is locked (fieldset disabled) from submit until the reload finishes, so no edit made
  // after the request was sent can be overwritten by the reloaded configuration.
  const save = async () => {
    setMessage(''); setDetails([]);
    // Never save a draft that differs from what a price field displays.
    const invalid = Object.entries(priceText).filter(([, text]) => toMicro(text) === undefined).map(([key]) => key.replace('|', ' '));
    if (invalid.length) { setMessage('价格格式无效（元/百万 tokens，最多 6 位小数，不能为负）'); setDetails(invalid); return; }
    setBusy(true);
    try {
      const r = await api({ action: 'save', expected_version: state.version, config: draft, note });
      if (r.body.ok) { setMessage(`已保存为版本 ${r.body.version}`); setNote(''); await load(); }
      else { setMessage(explain(r.body.code)); setDetails(r.body.details || []); }
    } finally { setBusy(false); }
  };
  const test = async id => { setTests(t => ({ ...t, [id]: '测试中…' })); const r = await api({ action: 'test', model_id: id });
    setTests(t => ({ ...t, [id]: r.body.ok ? `${r.body.model} · ${r.body.latency_ms} ms · ${r.body.usage?.input ?? '?'}/${r.body.usage?.output ?? '?'} tokens · ${cny(r.body.cost_micro_cny)}` : `失败：${testFailure(r.body)}` })); };
  const addModel = () => { const id = `${addProvider}:${addName.trim()}`; if (!addName.trim() || draft.models[id]) return; setDraft(d => ({ ...d, models: { ...d.models, [id]: newModel(addProvider, addName.trim()) } })); setAddName(''); };
  const restore = async v => {
    setBusy(true);
    try { const r = await api({ action: 'restore', expected_version: state.version, from_version: v, note: '' }); setMessage(r.body.ok ? `已恢复为新版本 ${r.body.version}` : explain(r.body.code)); if (r.body.ok) await load(); }
    finally { setBusy(false); }
  };
  const tabs = [['tasks', '任务'], ['models', '模型'], ['providers', '供应商'], ['history', '历史'], ['usage', '用量']];
  return (
    <main style={{ padding: 24, maxWidth: 1080, margin: '0 auto' }}>
      <h1 style={{ fontSize: 20 }}>大语言模型配置 <small style={{ color: 'var(--text-muted, #8a97a8)' }}>当前版本 {state.version}</small></h1>
      <nav style={{ display: 'flex', gap: 8, margin: '12px 0' }}>{tabs.map(([k, l]) => <button key={k} onClick={() => setTab(k)} aria-pressed={tab === k}>{l}</button>)}</nav>
      {state.brain && <p data-brain-model style={{ fontSize: 13, color: 'var(--text-muted, #8a97a8)' }}>
        Brain 分析模型：<strong style={{ color: 'var(--text, #e0e6ed)' }}>{state.brain.model}</strong>
        {state.brain.reported ? `（Brain 于 ${new Date(state.brain.reported_at).toLocaleString()} 上报）` : '（Brain 尚未上报，按默认值）'}
        。只读：在 Brain 主机上通过预算迁移切换，PA 的新分析任务随之使用该模型。</p>}
      {message && <p role="status">{message}</p>}
      {details.length > 0 && <ul role="alert">{details.map(d => <li key={d}>{d}</li>)}</ul>}
      <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      {tab === 'tasks' && <section style={box}>
        <p style={{ fontSize: 13, color: 'var(--text-muted, #8a97a8)' }}>修改 translate / digest 的模型或参数后，已有译文与摘要不再显示，直到重新生成；改回原设置即恢复。修改 polish / grain 会影响之后写入的日记与颗粒。</p>
        <table style={{ width: '100%', fontSize: 13 }}><thead><tr><th>任务</th><th>模型（按顺序尝试：首选 → 回退1 → 回退2）</th><th>温度</th><th>输出上限</th><th>单次超时 ms</th><th>总截止 ms</th></tr></thead>
          <tbody>{Object.keys(state.tasks).map(name => { const t = draft.tasks[name]; const artifact = state.tasks[name].artifact; return (
            <tr key={name}><td>{name}{artifact ? '（产物）' : ''}</td>
              <td><div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>{[0, 1, 2].slice(0, artifact ? 1 : 3).map(i => (
                <label key={i} style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 11, color: 'var(--text-muted, #8a97a8)' }}>{artifact ? '唯一模型' : ['首选', '回退1', '回退2'][i]}
                <select aria-label={`${name} 模型 ${i + 1}`} value={t.models[i] || ''} onChange={e => { const list = [...t.models]; if (e.target.value) list[i] = e.target.value; else list.splice(i); setTask(name, { models: list.filter(Boolean) }); }}>
                  {i > 0 && <option value="">（无）</option>}{modelIds.map(id => <option key={id} value={id}>{id}</option>)}
                </select></label>))}</div></td>
              <td><input aria-label={`${name} 温度`} type="number" step="0.1" min="0" max="2" value={t.temperature ?? ''} onChange={e => setTask(name, { temperature: e.target.value === '' ? null : Number(e.target.value) })} style={{ width: 64 }} /></td>
              <td><input aria-label={`${name} 输出上限`} type="number" value={t.max_tokens} onChange={e => setTask(name, { max_tokens: Number(e.target.value) })} style={{ width: 80 }} /></td>
              <td><input aria-label={`${name} 单次超时`} type="number" value={t.attempt_timeout_ms} onChange={e => setTask(name, { attempt_timeout_ms: Number(e.target.value) })} style={{ width: 80 }} /></td>
              <td><input aria-label={`${name} 总截止`} type="number" value={t.deadline_ms} onChange={e => setTask(name, { deadline_ms: Number(e.target.value) })} style={{ width: 80 }} /></td></tr>); })}</tbody></table>
      </section>}
      {tab === 'models' && <section style={box}>
        <table style={{ width: '100%', fontSize: 13 }}><thead><tr><th>模型</th><th>上下文</th><th>输出上限</th><th>返回模型须为</th><th>启用</th><th>JSON 模式</th><th>需 JSON 关键词</th><th>流式</th><th>输入价 元/百万 tokens</th><th>输出价 元/百万 tokens</th><th>价格版本</th><th /></tr></thead>
          <tbody>{Object.entries(draft.models).map(([id, m]) => (
            <tr key={id}><td>{id}</td>
              <td><input type="number" aria-label={`${id} 上下文`} value={m.context_tokens} onChange={e => setModel(id, { context_tokens: num(e.target.value) })} style={{ width: 90 }} /></td>
              <td><input type="number" aria-label={`${id} 输出上限`} value={m.max_output_tokens} onChange={e => setModel(id, { max_output_tokens: num(e.target.value) })} style={{ width: 80 }} /></td>
              <td><input aria-label={`${id} 返回模型`} value={m.expect_response_model ?? ''} onChange={e => setModel(id, { expect_response_model: e.target.value.trim() || null })} style={{ width: 150 }} /></td>
              {['enabled', 'json_mode', 'json_needs_keyword', 'stream'].map(k => <td key={k}><input type="checkbox" aria-label={`${id} ${k}`} checked={m[k]} onChange={e => setModel(id, { [k]: e.target.checked })} /></td>)}
              {['input', 'output'].map(k => { const key = `${id}|${k}`; return <td key={k}><input inputMode="decimal" aria-label={`${id} ${k} 价格`} aria-invalid={priceText[key] !== undefined && toMicro(priceText[key]) === undefined} placeholder="未知" value={priceText[key] ?? fromMicro(m.price[k])} style={{ width: 110 }}
                onChange={e => { const text = e.target.value.trim(); setPriceText(t => ({ ...t, [key]: text })); const v = toMicro(text); if (v === undefined) return;
                  const other = k === 'input' ? 'output' : 'input'; const base = state.config.models[id]?.price;
                  const changed = v !== base?.[k] || m.price[other] !== base?.[other];
                  setModel(id, { price: { ...m.price, [k]: v, version: (base?.version ?? 0) + (changed ? 1 : 0) || 1 } }); }} /></td>; })}
              <td>{m.price.version}</td>
              <td><button onClick={() => test(id)} disabled={!m.enabled || !state.config.models[id]}>测试调用</button> <small>{tests[id] || (!state.config.models[id] ? '保存后可测试' : '')}</small></td></tr>))}</tbody></table>
        <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
          <select aria-label="新模型供应商" value={addProvider} onChange={e => setAddProvider(e.target.value)}>{state.providers.map(p => <option key={p.id} value={p.id}>{p.id}</option>)}</select>
          <input aria-label="新模型名" list={`llm-presets-${addProvider}`} placeholder="模型名，如 deepseek-chat" value={addName} onChange={e => setAddName(e.target.value)} />
          <datalist id={`llm-presets-${addProvider}`}>{(PRESETS[addProvider] || []).map(n => <option key={n} value={n} />)}</datalist>
          <button onClick={addModel}>添加模型</button>
        </div>
      </section>}
      {tab === 'providers' && <section style={box}><ul>{state.providers.map(p => <li key={p.id}><b>{p.id}</b> {p.base} · 可用变量 {p.key_names.join(' / ')} · {p.configured ? `已配置（使用 ${p.key_in_use}）` : '未配置'}</li>)}</ul></section>}
      {['history', 'usage'].includes(tab) && sideError && <section style={box} role="alert">加载失败：{sideError} <button onClick={() => loadSide(tab)}>重试</button></section>}
      {tab === 'history' && !sideError && <section style={box}>{!history ? '加载中…' : <ul>{history.map((h, i) => <li key={h.version} style={{ marginBottom: 8 }}>
        v{h.version} · {new Date(h.created_at).toLocaleString('zh-CN')} · {h.created_by ? h.created_by.slice(0, 8) : '迁移'} · {h.note || '（无备注）'}
        {history[i + 1] && <div style={{ fontSize: 12, color: 'var(--text-muted, #8a97a8)' }}>变更：{diff(history[i + 1].config, h.config).join('，') || '无'}</div>}
        {h.version !== state.version && <button onClick={() => restore(h.version)}>恢复到此版本</button>}</li>)}</ul>}</section>}
      {tab === 'usage' && !sideError && <section style={box}>{!usage ? '加载中…' : <table style={{ width: '100%', fontSize: 13 }}><thead><tr><th>任务</th><th>模型</th><th>调用</th><th>尝试</th><th>失败</th><th>回退</th><th>费用</th><th>未知费用</th><th>错误类别</th></tr></thead>
        <tbody>{(usage.rows || []).map(r => <tr key={`${r.task}${r.provider_id}${r.model}`}><td>{r.task}</td><td>{r.provider_id}:{r.model}</td><td>{r.calls}</td><td>{r.attempts}</td><td>{r.failures}</td><td>{r.fallbacks}</td><td>{cny(r.cost_micro_cny)}</td><td>{r.unknown_cost}</td><td>{Object.entries(r.errors || {}).map(([k, v]) => `${k}:${v}`).join(' ')}</td></tr>)}</tbody></table>}<p style={{ fontSize: 12 }}>用量为尽力记录。</p></section>}
      {['tasks', 'models'].includes(tab) && <div style={{ display: 'flex', gap: 8 }}><input aria-label="备注" placeholder="备注（可选）" value={note} onChange={e => setNote(e.target.value)} maxLength={500} /><button onClick={save}>保存</button><button onClick={() => { setDraft(structuredClone(state.config)); setPriceText({}); }}>放弃修改</button></div>}
      </fieldset>
    </main>
  );
}

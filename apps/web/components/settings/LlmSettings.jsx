'use client';
import React, { useEffect, useRef, useState } from 'react';
import { defaultsFor } from '../../app/api/lib/llm/known-models.js';
import ProviderCard from './llm/ProviderCard.jsx';
import ModelPicker from './llm/ModelPicker.jsx';
import ModelRow from './llm/ModelRow.jsx';
import TaskChains from './llm/TaskChains.jsx';
import HistoryUsage from './llm/HistoryUsage.jsx';
import { api, cny, explain, muted, priced, same, testFailure, toMicro } from './llm/shared.js';
import { SettingsShell, SettingsPageHeader } from './shell/index.jsx';
// Provider-first three-step page (design 2026-10-18 §3): ① providers → ② models → ③ tasks, history/usage at the bottom.
// Keys never appear here; the page only says which Vercel variable a provider reads.
const REGION = { cn: 0, intl: 1, us: 2 };
const sortProviders = list => [...list].sort((a, b) => (b.configured - a.configured) || ((REGION[a.region] ?? 9) - (REGION[b.region] ?? 9)) || a.id.localeCompare(b.id));
// A new draft model: known defaults (with the suggested price) or the conservative fallback; price never carries `as_of`.
const draftModel = (provider, name) => { const d = defaultsFor(provider, name); return { model: { provider, name, enabled: true, context_tokens: d.context_tokens, max_output_tokens: d.max_output_tokens, json_mode: d.json_mode, json_needs_keyword: d.json_needs_keyword, stream: d.stream, expect_response_model: d.expect_response_model, price: { version: 1, input: d.price?.input ?? null, output: d.price?.output ?? null } }, meta: { suggestedPrice: !!d.price, unknown: !d.known } }; };
const okText = b => `${b.model} · ${b.latency_ms} ms · ${b.usage?.input ?? '?'}/${b.usage?.output ?? '?'} tokens · ${cny(b.cost_micro_cny)}`;
export default function LlmSettings() {
  const [state, setState] = useState(null), [draft, setDraft] = useState(null), [note, setNote] = useState('');
  const [message, setMessage] = useState(''), [details, setDetails] = useState([]), [busy, setBusy] = useState(false), [priceText, setPriceText] = useState({});
  const [meta, setMeta] = useState({}), [editGen, setEditGen] = useState({}), [tests, setTests] = useState({}), [connections, setConnections] = useState({});
  const [lists, setLists] = useState({}), [openProviders, setOpenProviders] = useState({}), [openModels, setOpenModels] = useState({});
  // Latest values for in-flight test responses to compare against (design §3② r4): a response is shown only
  // when its seq is still the newest for that key, the config version/load epoch is unchanged and the model
  // has not been edited since the request went out.
  const seqRef = useRef({}), versionRef = useRef(null), loadRef = useRef(0), genRef = useRef({}), loadSeqRef = useRef(0);
  versionRef.current = state?.version ?? null; genRef.current = editGen;
  // A load locks editing until it settles (so edits cannot race the incoming draft) and a superseded
  // load response is discarded (Codex code r3). Save keeps its own lock around its trailing load.
  const load = async () => {
    const mine = ++loadSeqRef.current;
    setBusy(true);
    try {
      const r = await api({ action: 'load' });
      if (mine !== loadSeqRef.current) return;
      if (!r.body.ok) { setMessage(explain(r.body.code)); return; }
      loadRef.current += 1;
      setState(r.body); setDraft(structuredClone(r.body.config)); setPriceText({}); setMeta({}); setEditGen({}); setTests({}); setConnections({});
    } finally { if (mine === loadSeqRef.current) setBusy(false); }
  };
  useEffect(() => { load(); }, []);
  if (!state || !draft) return <main style={{ padding: 24 }}>{message ? <>{message} <button type="button" onClick={() => { setMessage(''); load(); }}>重试</button></> : '加载中…'}</main>;
  const setTask = (name, patch) => setDraft(d => ({ ...d, tasks: { ...d.tasks, [name]: { ...d.tasks[name], ...patch } } }));
  // Any edit of a model bumps its edit generation and clears its previous test result (design §3② P2).
  const setModel = (id, patch) => {
    setDraft(d => ({ ...d, models: { ...d.models, [id]: { ...d.models[id], ...patch } } }));
    setEditGen(g => ({ ...g, [id]: (g[id] || 0) + 1 }));
    setTests(t => { const { [id]: _, ...rest } = t; return rest; });
    setConnections(c => Object.fromEntries(Object.entries(c).filter(([, v]) => v.model !== id)));
  };
  const addModel = (provider, name) => {
    const id = `${provider}:${name}`; if (draft.models[id]) return;
    const { model, meta: m } = draftModel(provider, name);
    setDraft(d => ({ ...d, models: { ...d.models, [id]: model } }));
    setMeta(x => ({ ...x, [id]: m })); setOpenModels(o => ({ ...o, [id]: true }));
  };
  const usedBy = id => Object.entries(draft.tasks).filter(([, t]) => (t.models || []).includes(id)).map(([n]) => n);
  const removeModel = id => {
    const tasks = usedBy(id);
    if (tasks.length) { setMessage(`${id} 正被任务 ${tasks.join('、')} 使用，先在任务里换掉再移除`); return; }
    setDraft(d => { const { [id]: _, ...models } = d.models; return { ...d, models }; });
    setPriceText(t => Object.fromEntries(Object.entries(t).filter(([k]) => !k.startsWith(`${id}|`))));
    setTests(t => { const { [id]: _, ...rest } = t; return rest; });
  };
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
  const restore = async v => {
    setBusy(true);
    try { const r = await api({ action: 'restore', expected_version: state.version, from_version: v, note: '' }); setMessage(r.body.ok ? `已恢复为新版本 ${r.body.version}` : explain(r.body.code)); if (r.body.ok) await load(); }
    finally { setBusy(false); }
  };
  // Why [测试调用] is disabled for a model, or null when it may run. Tests only ever hit the saved configuration.
  const testHint = id => {
    const saved = state.config.models[id], m = draft.models[id];
    if (!saved) return '保存后可测试';
    if (!same(saved, m)) return '有未保存改动，保存后再测';
    if (!saved.enabled) return '已停用';
    if (!priced(saved)) return '未填价格：调用会被预算准入拒绝，填价保存后再测';
    return null;
  };
  const runTest = async (key, id, write) => {
    const seq = (seqRef.current[key] = (seqRef.current[key] || 0) + 1);
    const stamp = { version: state.version, epoch: loadRef.current, gen: editGen[id] || 0 };
    write({ kind: 'running', model: id });
    const r = await api({ action: 'test', model_id: id, expected_version: stamp.version });
    if (seqRef.current[key] !== seq || versionRef.current !== stamp.version || loadRef.current !== stamp.epoch || (genRef.current[id] || 0) !== stamp.gen) return;
    if (!r.body.ok && r.body.code === 'LLM_CONFIG_CONFLICT') { setMessage(explain(r.body.code)); write(null); return; }
    // The echoed name is kept on success too, so an alias/new model can adopt it without first failing (Codex code r1).
    const echoed = typeof r.body.response_model === 'string' && /^[A-Za-z0-9._:/-]{1,100}$/.test(r.body.response_model) ? r.body.response_model : null;
    const quota = Number.isSafeInteger(r.body.tests_remaining) ? ` · 本小时还可测试 ${r.body.tests_remaining} 次` : '';
    write(r.body.ok ? { kind: 'ok', model: id, text: okText(r.body) + quota, response_model: echoed }
      : { kind: 'fail', model: id, text: `失败：${testFailure(r.body)}`, response_model: r.body.last_code === 'LLM_MODEL_MISMATCH' ? echoed : null });
  };
  const writeTest = id => v => setTests(t => { if (v === null) { const { [id]: _, ...rest } = t; return rest; } return { ...t, [id]: v }; });
  const writeConnection = pid => v => setConnections(c => { if (v === null) { const { [pid]: _, ...rest } = c; return rest; } return { ...c, [pid]: v }; });
  // Connection test uses the first SAVED, enabled, priced model of the provider (design §3①).
  const connectionModel = pid => Object.entries(state.config.models).find(([, m]) => m.provider === pid && m.enabled && priced(m))?.[0] || null;
  const refresh = async pid => {
    setLists(l => ({ ...l, [pid]: { ...l[pid], loading: true } }));
    const r = await api({ action: 'list_models', provider_id: pid, force: !!lists[pid]?.result });
    setLists(l => ({ ...l, [pid]: { loading: false, result: r.body } }));
  };
  const editModel = id => {
    const pid = draft.models[id]?.provider; if (!pid) return;
    setOpenProviders(o => ({ ...o, [pid]: true })); setOpenModels(o => ({ ...o, [id]: true }));
    setTimeout(() => document.getElementById(`model-${id}`)?.scrollIntoView?.({ behavior: 'smooth', block: 'center' }), 0);
  };
  // Every provider from the server catalogue, plus a placeholder card for any model whose provider is no longer listed.
  // Models and tasks that differ from the saved configuration (drives the sticky save bar).
  const unsaved = [...new Set([...Object.keys(draft.models), ...Object.keys(state.config.models)])].filter(id => !same(draft.models[id], state.config.models[id])).length
    + Object.keys(draft.tasks).filter(name => !same(draft.tasks[name], state.config.tasks[name])).length
    // An invalid price lives only in priceText (the draft is never updated with it) but is still a pending edit (Codex r1).
    + Object.values(priceText).filter(text => toMicro(text) === undefined).length;
  const providers = sortProviders([...state.providers, ...[...new Set(Object.values(draft.models).map(m => m.provider))].filter(pid => !state.providers.some(p => p.id === pid)).map(pid => ({ id: pid, label: pid, region: null, key_names: [], configured: false }))]);
  return (
    <SettingsShell maxWidth={1080}>
    <main style={{ minWidth: 0 }}>
      {/* Unified settings header (hub design 2026-10-18 §2): version + reload keep their text in the right slot;
          two-item segmented nav — provider cards already contain their models, so no separate models anchor. */}
      <SettingsPageHeader title="大语言模型" group="知识与模型" hubLabel="设置" backLabel="返回设置"
        right={<><span style={muted}>当前版本 {state.version}</span><button type="button" onClick={load} disabled={busy} style={{ fontSize: 12 }}>重新加载</button></>} />
      <nav className="pa-settings-segments" aria-label="页内导航"><a href="#providers">供应商与模型</a><a href="#tasks">任务</a></nav>
      <p style={{ ...muted, fontSize: 13 }}>① 选一家已配置密钥的供应商 → ② 刷新列表并勾选模型、核对价格、保存后测试 → ③ 把模型分配给任务。密钥只放 Vercel 环境变量，页面不显示也不输入。</p>
      {state.brain && <p data-brain-model style={{ fontSize: 13, color: 'var(--text-muted, #8a97a8)' }}>
        Brain 分析模型：<strong style={{ color: 'var(--text, #e0e6ed)' }}>{state.brain.model}</strong>
        {state.brain.reported ? `（Brain 于 ${new Date(state.brain.reported_at).toLocaleString()} 上报）` : '（Brain 尚未上报，按默认值）'}
        。只读：在 Brain 主机上通过预算迁移切换，PA 的新分析任务随之使用该模型。</p>}
      {message && <p role="status">{message}</p>}
      {details.length > 0 && <ul role="alert">{details.map(d => <li key={d}>{d}</li>)}</ul>}
      <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        <h2 id="providers" style={{ fontSize: 16, scrollMarginTop: 16 }}>① 供应商 · ② 模型</h2>
        {providers.map(p => {
          const mine = Object.entries(draft.models).filter(([, m]) => m.provider === p.id);
          const connId = connectionModel(p.id);
          return (
            <ProviderCard key={p.id} provider={p} enabledCount={mine.filter(([, m]) => m.enabled).length} modelCount={mine.length}
              expanded={!!openProviders[p.id]} onToggle={() => setOpenProviders(o => ({ ...o, [p.id]: !o[p.id] }))}
              list={lists[p.id]} onRefresh={() => refresh(p.id)}
              connection={connections[p.id]} connectionHint={connId ? null : '先保存一个带价格的已启用模型'} onTestConnection={() => connId && runTest(`conn:${p.id}`, connId, writeConnection(p.id))}>
              {p.configured && <ModelPicker provider={p} refreshed={lists[p.id]?.result?.ok ? lists[p.id].result.models : null} configuredNames={mine.map(([, m]) => m.name)} onAdd={name => addModel(p.id, name)} />}
              {!p.configured && <p style={muted}>密钥未配置：只能查看和编辑已加入的模型，不能刷新列表或测试。</p>}
              <ul style={{ padding: 0, margin: '8px 0 0' }}>
                {mine.length === 0 && <li style={{ ...muted, listStyle: 'none' }}>尚无已加入模型</li>}
                {mine.map(([id, m]) => <ModelRow key={id} id={id} model={m} saved={state.config.models[id]} meta={meta[id]} test={tests[id]} testHint={testHint(id)}
                  expanded={!!openModels[id]} onToggle={() => setOpenModels(o => ({ ...o, [id]: !o[id] }))}
                  onChange={patch => setModel(id, patch)} onTest={() => runTest(`test:${id}`, id, writeTest(id))} onAdopt={name => setModel(id, { expect_response_model: name })}
                  onRemove={() => removeModel(id)} priceText={priceText} setPriceText={setPriceText} />)}
              </ul>
            </ProviderCard>);
        })}
        <TaskChains tasks={state.tasks} draft={draft} providers={state.providers} setTask={setTask} onEditModel={editModel} />
        {/* Sticky save bar: the page is long, so the save button must never be off-screen; it also says how many
            models/tasks differ from the saved version (owner feedback 2026-10-18). */}
        <div data-save-bar style={{ position: 'sticky', bottom: 0, zIndex: 2, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', padding: '10px 12px', margin: '0 -4px 16px', borderTop: '1px solid var(--border-glow, rgba(100,210,255,0.2))', borderRadius: 12, background: 'var(--bg-1, #0d1420)', boxShadow: '0 -8px 24px rgba(0,0,0,0.35)' }}>
          <span style={{ fontSize: 13, color: unsaved ? 'var(--accent, #e8a87c)' : 'var(--text-muted, #8a97a8)', flex: '1 1 160px', minWidth: 0 }}>{unsaved ? `${unsaved} 处未保存的改动` : `没有未保存的改动 · 版本 ${state.version}`}</span>
          <input aria-label="备注" placeholder="备注（可选）" value={note} onChange={e => setNote(e.target.value)} maxLength={500} style={{ flex: '2 1 200px', minWidth: 0 }} />
          <button type="button" onClick={save}>保存</button>
          <button type="button" onClick={() => { setDraft(structuredClone(state.config)); setPriceText({}); setMeta({}); }} disabled={!unsaved}>放弃修改</button>
        </div>
        <HistoryUsage version={state.version} onRestore={restore} reloadKey={loadRef.current} />
      </fieldset>
    </main>
    </SettingsShell>
  );
}

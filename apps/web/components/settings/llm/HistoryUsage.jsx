'use client';
import React, { useEffect, useState } from 'react';
import { api, box, cny, diffPaths, explain, muted } from './shared.js';
// Design §3: the two existing views, folded at the bottom. A failed read is shown as a failure with
// retry, never as an empty history or zero spending.
export default function HistoryUsage({ version, onRestore, reloadKey }) {
  const [open, setOpen] = useState(null), [history, setHistory] = useState(null), [usage, setUsage] = useState(null), [error, setError] = useState('');
  const load = async which => {
    setError('');
    if (which === 'history') { setHistory(null); const r = await api({ action: 'history' }); if (r.body.ok) setHistory(r.body.versions); else setError(explain(r.body.code)); }
    if (which === 'usage') { setUsage(null); const r = await api({ action: 'usage', days: 7 }); if (r.body.ok) setUsage(r.body); else setError(explain(r.body.code)); }
  };
  useEffect(() => { if (open) load(open); }, [open, reloadKey]);
  return (
    <section style={box}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {[['history', '历史'], ['usage', '用量']].map(([k, l]) => <button key={k} type="button" aria-pressed={open === k} onClick={() => setOpen(open === k ? null : k)}>{l}</button>)}
      </div>
      {open && error && <p role="alert">加载失败：{error} <button type="button" onClick={() => load(open)}>重试</button></p>}
      {open === 'history' && !error && (!history ? <p style={muted}>加载中…</p> : <ul>{history.map((h, i) => <li key={h.version} style={{ marginBottom: 8, fontSize: 13 }}>
        v{h.version} · {new Date(h.created_at).toLocaleString('zh-CN')} · {h.created_by ? h.created_by.slice(0, 8) : '迁移'} · {h.note || '（无备注）'}
        {history[i + 1] && <div style={muted}>变更：{diffPaths(history[i + 1].config, h.config).join('，') || '无'}</div>}
        {h.version !== version && <button type="button" onClick={() => onRestore(h.version)}>恢复到此版本</button>}</li>)}</ul>)}
      {open === 'usage' && !error && (!usage ? <p style={muted}>加载中…</p> : <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', fontSize: 13 }}><thead><tr><th>任务</th><th>模型</th><th>调用</th><th>尝试</th><th>失败</th><th>回退</th><th>费用</th><th>未知费用</th><th>错误类别</th></tr></thead>
          <tbody>{(usage.rows || []).map(r => <tr key={`${r.task}${r.provider_id}${r.model}`}><td>{r.task}</td><td>{r.provider_id}:{r.model}</td><td>{r.calls}</td><td>{r.attempts}</td><td>{r.failures}</td><td>{r.fallbacks}</td><td>{cny(r.cost_micro_cny)}</td><td>{r.unknown_cost}</td><td>{Object.entries(r.errors || {}).map(([k, v]) => `${k}:${v}`).join(' ')}</td></tr>)}</tbody></table>
        <p style={muted}>用量为尽力记录（近 7 天）。</p></div>)}
    </section>
  );
}

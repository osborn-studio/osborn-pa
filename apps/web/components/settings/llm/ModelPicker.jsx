'use client';
import React, { useState } from 'react';
import { suggest } from '../../../app/api/lib/llm/known-models.js';
import { muted, row } from './shared.js';
// Design §3②: list = refreshed ∪ configured ∪ built-in suggestions, deduped; the default filter hides
// non-chat ids; configured models are checked and cannot be unchecked here (use 停用/移除 on the row).
export const NON_CHAT = /embedding|embed|tts|whisper|audio|transcri|image|dall|realtime|moderation|rerank|vision-only/i;
export default function ModelPicker({ provider, refreshed, configuredNames, onAdd }) {
  const [chatOnly, setChatOnly] = useState(true), [query, setQuery] = useState(''), [custom, setCustom] = useState('');
  const seen = new Map();
  for (const m of refreshed || []) seen.set(m.id, { id: m.id, known: m.known === true, source: 'refreshed' });
  for (const name of configuredNames) if (!seen.has(name)) seen.set(name, { id: name, known: false, source: 'configured' });
  for (const s of suggest(provider.id)) if (!seen.has(s.id)) seen.set(s.id, { id: s.id, known: true, source: 'suggested', hint: s.hint });
  const configured = new Set(configuredNames);
  const q = query.trim().toLowerCase();
  const items = [...seen.values()].filter(m => configured.has(m.id) || !chatOnly || !NON_CHAT.test(m.id)).filter(m => !q || m.id.toLowerCase().includes(q)).sort((a, b) => a.id.localeCompare(b.id));
  const add = name => { const n = name.trim(); if (n && !configured.has(n)) onAdd(n); };
  return (
    <div style={{ marginTop: 8 }}>
      <div style={row}>
        <input aria-label={`${provider.id} 搜索模型`} placeholder="搜索模型" value={query} onChange={e => setQuery(e.target.value)} style={{ flex: '1 1 160px', minWidth: 0 }} />
        <label style={{ ...muted, display: 'flex', gap: 4, alignItems: 'center' }}><input type="checkbox" aria-label={`${provider.id} 只看聊天模型`} checked={chatOnly} onChange={e => setChatOnly(e.target.checked)} />只看聊天模型</label>
      </div>
      <p style={muted}>{refreshed ? `列表来自供应商（${refreshed.length} 个）与内置建议` : '尚未刷新：显示已配置与内置建议'}</p>
      <ul style={{ listStyle: 'none', padding: 0, margin: '8px 0', display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {items.map(m => <li key={m.id} style={{ flex: '1 1 220px', minWidth: 0 }}>
          <label style={{ display: 'flex', gap: 6, alignItems: 'baseline', fontSize: 13 }}>
            <input type="checkbox" aria-label={`${provider.id} 选择 ${m.id}`} checked={configured.has(m.id)} disabled={configured.has(m.id)} onChange={() => add(m.id)} />
            <span style={{ overflowWrap: 'anywhere' }}>{m.id} {m.known && <small style={muted}>有内置默认</small>}{m.hint && <small style={muted}> · {m.hint}</small>}</span>
          </label></li>)}
        {items.length === 0 && <li style={muted}>没有匹配的模型</li>}
      </ul>
      <div style={row}>
        <input aria-label={`${provider.id} 自定义模型名`} placeholder="自定义模型名（任何该供应商接受的名字）" value={custom} onChange={e => setCustom(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); add(custom); setCustom(''); } }} style={{ flex: '1 1 200px', minWidth: 0 }} />
        <button type="button" onClick={() => { add(custom); setCustom(''); }}>添加模型</button>
      </div>
    </div>
  );
}

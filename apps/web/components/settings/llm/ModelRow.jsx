'use client';
import React from 'react';
import { cny, danger, field, fromMicro, muted, num, priced, row, toMicro, tokensK } from './shared.js';
// One configured model (design §3②): a summary line, an expandable editor with every field,
// [测试调用] (saved, unchanged, enabled, priced models only), [停用]/[启用] and [移除].
export default function ModelRow({ id, model: m, saved, meta, test, testHint, expanded, onToggle, onChange, onTest, onAdopt, onRemove, priceText, setPriceText }) {
  const tags = [m.json_mode && 'JSON', m.json_needs_keyword && 'JSON 关键词', m.stream && '流式'].filter(Boolean);
  const onPrice = (k, raw) => {
    const key = `${id}|${k}`, text = raw.trim();
    setPriceText(t => ({ ...t, [key]: text }));
    const v = toMicro(text); if (v === undefined) return;
    const other = k === 'input' ? 'output' : 'input', base = saved?.price;
    const changed = v !== base?.[k] || m.price[other] !== base?.[other];
    onChange({ price: { ...m.price, [k]: v, version: (base?.version ?? 0) + (changed ? 1 : 0) || 1 } });
  };
  return (
    <li id={`model-${id}`} data-model={id} style={{ padding: '8px 0', borderTop: '1px solid var(--border, rgba(100,210,255,0.12))', listStyle: 'none', minWidth: 0 }}>
      <div style={{ ...row, justifyContent: 'space-between' }}>
        <div style={{ flex: '1 1 240px', minWidth: 0, fontSize: 13 }}>
          <strong style={{ overflowWrap: 'anywhere', textDecoration: m.enabled ? 'none' : 'line-through' }}>{m.name}</strong>
          <span style={muted}> · 上下文 {tokensK(m.context_tokens)} · 输出 {tokensK(m.max_output_tokens)}{tags.length ? ` · ${tags.join(' / ')}` : ''}</span>
          {!m.enabled && <span style={muted}> · 已停用</span>}
          {!saved && <span style={muted}> · 新加入，未保存</span>}
          <div>
            {priced(m) ? <span style={muted}>价格 {fromMicro(m.price.input)} / {fromMicro(m.price.output)} 元/百万 tokens{meta?.suggestedPrice && !saved ? ' · 建议价 · 请按供应商价目核对' : ''}</span>
              : <span style={danger} data-price-missing>未填价格：调用会被预算准入拒绝</span>}
            {meta?.unknown && !saved && <span style={muted}> · 默认值，未核对</span>}
          </div>
          {test && <div data-test-result style={test.kind === 'fail' ? danger : muted}>最近测试：{test.kind === 'running' ? '测试中…' : test.text}
            {test.kind !== 'running' && test.response_model && test.response_model !== m.expect_response_model && <> <button type="button" onClick={() => onAdopt(test.response_model)}>采用返回名 `{test.response_model}`</button></>}</div>}
        </div>
        <div style={row}>
          <button type="button" onClick={onTest} disabled={!!testHint || test?.kind === 'running'} title={testHint || undefined}>测试调用</button>
          <button type="button" aria-label={`${id} ${m.enabled ? '停用' : '启用'}`} onClick={() => onChange({ enabled: !m.enabled })}>{m.enabled ? '停用' : '启用'}</button>
          <button type="button" aria-label={`${id} 移除`} onClick={onRemove}>移除</button>
          <button type="button" aria-label={`${id} 修改`} aria-expanded={expanded} onClick={onToggle}>{expanded ? '收起' : '修改'}</button>
        </div>
      </div>
      {testHint && <p style={muted}>{testHint}</p>}
      {expanded && <div style={{ ...row, marginTop: 8 }}>
        <label style={field}>上下文 tokens<input type="number" aria-label={`${id} 上下文`} value={m.context_tokens ?? ''} onChange={e => onChange({ context_tokens: num(e.target.value) })} style={{ width: 96 }} /></label>
        <label style={field}>输出上限 tokens<input type="number" aria-label={`${id} 输出上限`} value={m.max_output_tokens ?? ''} onChange={e => onChange({ max_output_tokens: num(e.target.value) })} style={{ width: 96 }} /></label>
        <label style={field}>返回模型须为<input aria-label={`${id} 返回模型`} value={m.expect_response_model ?? ''} placeholder="留空 = 不校验" onChange={e => onChange({ expect_response_model: e.target.value.trim() || null })} style={{ width: 180 }} /></label>
        {[['enabled', '启用'], ['json_mode', 'JSON 模式'], ['json_needs_keyword', '需 JSON 关键词'], ['stream', '流式']].map(([k, label]) => (
          <label key={k} style={{ ...field, flexDirection: 'row', alignItems: 'center', gap: 4 }}><input type="checkbox" aria-label={`${id} ${k}`} checked={!!m[k]} onChange={e => onChange({ [k]: e.target.checked })} />{label}</label>))}
        {[['input', '输入价'], ['output', '输出价']].map(([k, label]) => { const key = `${id}|${k}`, invalid = priceText[key] !== undefined && toMicro(priceText[key]) === undefined; return (
          <label key={k} style={field}>{label}（元/百万 tokens）<input inputMode="decimal" aria-label={`${id} ${k} 价格`} aria-invalid={invalid} placeholder="未知" value={priceText[key] ?? fromMicro(m.price[k])} onChange={e => onPrice(k, e.target.value)} style={{ width: 110 }} /></label>); })}
        <span style={muted}>价格版本 {m.price.version}{saved?.price ? ` · 当前成本 ${cny(saved.price.input)}/${cny(saved.price.output)} 每百万` : ''}</span>
      </div>}
    </li>
  );
}

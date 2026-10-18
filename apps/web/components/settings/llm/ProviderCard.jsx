'use client';
import React from 'react';
import { box, danger, listFailure, minutesAgo, muted, row } from './shared.js';
export const VERCEL_HINT = '在 Vercel 项目 tidecalendar-web 的 Production 环境添加变量';
// Design §3①: one card per provider. Configured → all buttons; unconfigured → greyed, names the exact
// variable(s) to set, only [展开] (to see already-configured models) remains.
export default function ProviderCard({ provider: p, enabledCount, modelCount, expanded, onToggle, list, onRefresh, connection, connectionHint, onTestConnection, children }) {
  const keys = (p.key_names || []).map(k => `\`${k}\``).join(' 或 ');
  return (
    <section data-provider={p.id} style={{ ...box, opacity: p.configured ? 1 : 0.7 }}>
      <div style={{ ...row, justifyContent: 'space-between' }}>
        <div style={{ flex: '1 1 220px', minWidth: 0 }}>
          <strong style={{ fontSize: 15 }}>{p.label || p.id}</strong> <small style={muted}>{p.id}{p.region ? ` · ${p.region}` : ''}</small>
          <div style={{ fontSize: 13 }}>{p.configured ? <>密钥：已配置（<code>{p.key_in_use}</code>）</> : <span style={danger}>未配置密钥 —— {VERCEL_HINT} {keys}，重新部署后生效</span>}</div>
          <div style={muted}>已启用模型 {enabledCount} / 已加入 {modelCount}</div>
        </div>
        <div style={row}>
          {p.configured && <button type="button" aria-label={`${p.id} 测试连接`} onClick={onTestConnection} disabled={!!connectionHint || connection?.kind === 'running'} title={connectionHint || undefined}>测试连接</button>}
          {p.configured && <button type="button" aria-label={`${p.id} 刷新模型列表`} onClick={onRefresh} disabled={list?.loading}>{list?.loading ? '刷新中…' : list?.result ? '重新刷新' : '刷新模型列表'}</button>}
          <button type="button" aria-label={`${p.id} 展开`} aria-expanded={expanded} onClick={onToggle}>{expanded ? '收起' : '展开'}</button>
        </div>
      </div>
      {p.configured && connectionHint && <p style={muted}>测试连接：{connectionHint}</p>}
      {connection && <p data-connection-result style={connection.kind === 'fail' ? danger : muted}>连接测试：{connection.kind === 'running' ? '测试中…' : connection.text}</p>}
      {list?.result && (list.result.ok
        ? <p style={muted}>{list.result.models.length} 个可用模型，{minutesAgo(list.result.fetched_at)}刷新{list.result.cached ? '（缓存）' : ''}</p>
        : <p style={danger} role="alert">刷新失败：{listFailure(list.result)}。已退回到内置建议列表，仍可手动输入模型名。 <button type="button" onClick={onRefresh}>重试</button></p>)}
      {expanded && children}
    </section>
  );
}

'use client';
import React from 'react';
import { eligibility } from './task-eligibility.js';
import { box, danger, field, muted, row, tokensK } from './shared.js';
const SLOT = ['首选', '回退1', '回退2'];
// One line per task (design §3③). Unknown tasks fall back to a generic line; artifact tasks explain the consequence.
const DESC = {
  polish: '日记润色；改动影响之后写入的日记',
  classify: '输入分类（JSON）',
  title: '生成标题',
  understand: '理解输入并结构化（JSON）',
  understand_match: '理解结果匹配',
  briefing: '每日简报（JSON）',
  grain: '颗粒抽取（JSON）；改动影响之后写入的颗粒',
  portal_translate: '门户界面翻译',
  reschedule: '改期解析',
  voice_command: '语音指令解析（JSON）',
  translate: '文章翻译（流式）',
  digest: '文章摘要',
};
const describe = (name, spec) => `${DESC[name] || '任务'}${spec.artifact ? '（产物任务，只能一个模型；改动后已有产物不再显示，直到重新生成）' : ''}${spec.requireResponseModel ? '；要求模型填写返回模型名' : ''}${spec.output === 'stream' ? '；要求模型支持流式' : ''}`;
// Design §3③: every task from the server catalogue, every field preserved (unknown fields ride along in the
// draft untouched), selectors grouped by provider with ineligible models as disabled options carrying the reason.
export default function TaskChains({ tasks, draft, providers, setTask, onEditModel }) {
  const label = id => providers.find(p => p.id === id)?.label || id;
  const groups = Object.entries(draft.models).reduce((acc, [id, m]) => ((acc[m.provider] ||= []).push([id, m]), acc), {});
  return (
    <section id="tasks" style={{ ...box, scrollMarginTop: 16 }}>
      <h2 style={{ fontSize: 16, margin: '0 0 8px' }}>③ 任务</h2>
      <p style={muted}>修改 translate / digest 的模型或参数后，已有译文与摘要不再显示，直到重新生成；改回原设置即恢复。修改 polish / grain 会影响之后写入的日记与颗粒。选择器里灰掉的模型附带原因；条件与服务端校验一致。</p>
      <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {Object.keys(tasks).map(name => {
          const spec = tasks[name], t = draft.tasks[name];
          if (!t) return <li key={name} style={danger}>{name}：配置里缺少此任务，保存会被拒绝</li>;
          const slots = spec.artifact ? 1 : 3;
          const check = id => eligibility(id, draft.models[id], name, t, spec);
          const problems = (t.models || []).map(id => [id, check(id)]).filter(([, e]) => !e.ok);
          return (
            <li key={name} data-task={name} style={{ padding: '10px 0', borderTop: '1px solid var(--border, rgba(100,210,255,0.12))' }}>
              <div style={{ fontSize: 13 }}><strong>{name}</strong>{spec.artifact ? '（产物）' : ''} <span style={muted}>—— {describe(name, spec)}</span></div>
              <div style={{ ...row, marginTop: 6 }}>
                {Array.from({ length: slots }, (_, i) => (
                  <label key={i} style={field}>{spec.artifact ? '唯一模型' : SLOT[i]}
                    <select aria-label={`${name} 模型 ${i + 1}`} value={t.models[i] || ''} style={{ maxWidth: '100%' }}
                      onChange={e => { const list = [...t.models]; if (e.target.value) list[i] = e.target.value; else list.splice(i); setTask(name, { models: list.filter(Boolean) }); }}>
                      {i > 0 && <option value="">（无）</option>}
                      {i === 0 && !t.models[0] && <option value="">（请选择）</option>}
                      {Object.entries(groups).map(([pid, list]) => <optgroup key={pid} label={label(pid)}>
                        {list.map(([id, m]) => { const e = check(id); return <option key={id} value={id} disabled={!e.ok}>{m.name} · {tokensK(m.context_tokens)}{m.json_mode ? ' · JSON' : ''}{m.stream ? ' · 流式' : ''}{e.ok ? '' : `（${e.reasons.join('；')}）`}</option>; })}
                      </optgroup>)}
                    </select></label>))}
                <label style={field}>温度<input aria-label={`${name} 温度`} type="number" step="0.1" min="0" max="2" value={t.temperature ?? ''} onChange={e => setTask(name, { temperature: e.target.value === '' ? null : Number(e.target.value) })} style={{ width: 64 }} /></label>
                <label style={field}>输出上限<input aria-label={`${name} 输出上限`} type="number" value={t.max_tokens ?? ''} onChange={e => setTask(name, { max_tokens: Number(e.target.value) })} style={{ width: 80 }} /></label>
                <label style={field}>单次超时 ms<input aria-label={`${name} 单次超时`} type="number" value={t.attempt_timeout_ms ?? ''} onChange={e => setTask(name, { attempt_timeout_ms: Number(e.target.value) })} style={{ width: 80 }} /></label>
                <label style={field}>总截止 ms<input aria-label={`${name} 总截止`} type="number" value={t.deadline_ms ?? ''} onChange={e => setTask(name, { deadline_ms: Number(e.target.value) })} style={{ width: 80 }} /></label>
              </div>
              {problems.map(([id, e]) => { const serverRejects = e.reasons.some(r => r !== '缺价格'); return (
                <p key={id} data-task-problem style={danger}>{id}：{e.reasons.join('；')}，{serverRejects ? '保存会被拒绝' : '保存可以，但调用会被预算准入拒绝'}。 <button type="button" onClick={() => onEditModel(id)}>去修改模型参数</button></p>); })}
            </li>);
        })}
      </ul>
    </section>
  );
}

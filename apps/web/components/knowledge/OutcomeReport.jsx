'use client';
// Calibration report (knowledge loop item 9): Brain's verdict against the owner's blind before
// labels and after-reading outcomes. Descriptive statistics only; no automatic adjustment.
import { useEffect, useState } from 'react';
import { dimensionNames } from './MachineAnalysis.jsx';

const BEFORE = { worth_reading: '值得读', skim: '略读', skip: '不读' };
const VERDICT = { read: '值得精读', skim: '可略读', verify: '需核实', skip: '可跳过', none: '无分析' };
const pct = (r) => (r.rate === null ? '—' : `${Math.round(r.rate * 100)}%`);
const mean = (s) => (s.mean === null ? '—' : s.mean.toFixed(2));
const page = { maxWidth: 880, margin: '0 auto', padding: '24px 16px 64px', display: 'grid', gap: 24, color: 'var(--text, #e0e6ed)', lineHeight: 1.6 };
const table = { borderCollapse: 'collapse', width: '100%', fontSize: 13 };
const cell = { border: '1px solid var(--border, rgba(100,210,255,0.14))', padding: '6px 8px', textAlign: 'center' };

export default function OutcomeReport() {
  const [state, setState] = useState({ report: null, error: null });
  useEffect(() => {
    fetch('/api/knowledge-outcome', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ action: 'report' }) })
      .then(async (r) => { const d = await r.json().catch(() => null); if (!r.ok || !d?.report) throw new Error(); setState({ report: d.report, error: null }); })
      .catch(() => setState({ report: null, error: '报告暂不可用，请稍后重试。' }));
  }, []);
  const r = state.report;
  return (
    <main style={page}>
      <a href="/knowledge" style={{ color: 'var(--primary, #4ecdc4)' }}>← 返回资料库</a>
      <h1 style={{ margin: 0, fontSize: 24 }}>读前读后校准报告</h1>
      <p style={{ margin: 0, fontSize: 13 }}>
        <a href="/knowledge?labelling=on" style={{ color: 'var(--primary, #4ecdc4)', fontWeight: 600 }}>开始盲标 →</a>
        <span style={{ color: 'var(--text-muted, #8a97a8)' }}>　从这里进入资料库会先开启标注模式，列表和文章里都不会先看到 Brain 结论。</span>
      </p>
      <p style={{ margin: 0, fontSize: 13, color: 'var(--text-muted, #8a97a8)' }}>
        正向结果 = 读后「有用」，或「改变了看法」/「采取了行动」；只读过不算。一致矩阵只用盲标的读前判断。报告只做描述，不会自动调整推荐。
      </p>
      {state.error && <p role="alert">{state.error}</p>}
      {!r && !state.error && <p role="status">正在生成报告…</p>}
      {r && <>
        <section aria-label="进度">
          <p style={{ margin: 0 }}>盲标成对 <strong>{r.progress.paired_blind} / {r.progress.target}</strong> 篇 · 读前 {r.progress.before} · 读后 {r.progress.after} · 成对 {r.progress.paired}{r.progress.too_quick ? ` · 过快未计入 ${r.progress.too_quick}（读后距读前不足 1 分钟）` : ''}</p>
          <p role="note" style={{ margin: '4px 0 0', fontSize: 13 }}>{r.note}</p>
        </section>
        <section aria-label="读前判断与 Brain 结论">
          <h2 style={{ fontSize: 16 }}>读前判断 × Brain 结论（盲标 {r.agreement.n} 篇）</h2>
          <table style={table}><thead><tr><th style={cell}>读前 \ Brain</th>{r.agreement.columns.map((c) => <th key={c} style={cell}>{VERDICT[c]}</th>)}</tr></thead>
            <tbody>{r.agreement.rows.map((b) => <tr key={b}><th style={cell}>{BEFORE[b]}</th>{r.agreement.columns.map((c) => <td key={c} style={cell}>{r.agreement.cells[b][c]}</td>)}</tr>)}</tbody></table>
        </section>
        <section aria-label="正向结果率">
          <h2 style={{ fontSize: 16 }}>正向结果率</h2>
          <table style={table}><thead><tr><th style={cell}>Brain 结论</th><th style={cell}>篇数</th><th style={cell}>正向</th><th style={cell}>比例</th></tr></thead>
            <tbody>{Object.entries(r.byVerdict).map(([k, v]) => <tr key={k}><th style={cell}>{VERDICT[k]}</th><td style={cell}>{v.n}</td><td style={cell}>{v.positive}</td><td style={cell}>{pct(v)}</td></tr>)}</tbody></table>
          <table style={{ ...table, marginTop: 12 }}><thead><tr><th style={cell}>我的读前判断</th><th style={cell}>篇数</th><th style={cell}>正向</th><th style={cell}>比例</th></tr></thead>
            <tbody>{Object.entries(r.byBefore).map(([k, v]) => <tr key={k}><th style={cell}>{BEFORE[k]}</th><td style={cell}>{v.n}</td><td style={cell}>{v.positive}</td><td style={cell}>{pct(v)}</td></tr>)}</tbody></table>
        </section>
        <section aria-label="八维与结果">
          <h2 style={{ fontSize: 16 }}>八维评分：正向 vs 其他（均值，0–3）</h2>
          <table style={table}><thead><tr><th style={cell}>维度</th><th style={cell}>正向（篇）</th><th style={cell}>其他（篇）</th></tr></thead>
            <tbody>{r.dimensions.map((d) => <tr key={d.id}><th style={cell}>{dimensionNames[d.id]}</th><td style={cell}>{mean(d.positive)}（{d.positive.n}）</td><td style={cell}>{mean(d.other)}（{d.other.n}）</td></tr>)}</tbody></table>
        </section>
      </>}
    </main>
  );
}

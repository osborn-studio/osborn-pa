'use client';
// Before/after reading labels (knowledge loop item 9). The before label is given once (optionally
// blind to Brain's verdict); the after outcome can be changed. Positive outcome for calibration:
// "useful", or a changed view / an action taken. Nothing here changes recommendations.
import { useEffect, useRef, useState } from 'react';
import { useLabellingMode, wasVerdictSeen } from './useLabellingMode.js';
import { tooQuick } from '../../app/api/lib/knowledge/outcome-rules.js';

const BEFORE = [['worth_reading', '值得读'], ['skim', '略读'], ['skip', '不读']];
const AFTER = [['useful', '有用'], ['neutral', '一般'], ['not_useful', '没用']];
const FLAGS = [['changed_view', '改变了看法'], ['action_taken', '采取了行动']];
const label = (pairs, key) => pairs.find(([k]) => k === key)?.[1];
const box = { display: 'grid', gap: 8, margin: '0 0 16px', padding: '10px 12px', borderRadius: 8, border: '1px solid var(--border, rgba(100,210,255,0.14))', background: 'var(--bg-2, #111a2b)', fontSize: 13 };
const chip = (on) => ({ minHeight: 34, padding: '0 12px', borderRadius: 8, border: `1px solid ${on ? 'rgba(78,205,196,0.5)' : 'var(--border, rgba(100,210,255,0.14))'}`, background: on ? 'rgba(78,205,196,0.16)' : 'transparent', color: 'var(--text, #e0e6ed)', cursor: 'pointer', fontSize: 13 });

async function call(body) {
  const res = await fetch('/api/knowledge-outcome', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin' });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.ok) throw new Error(data?.error?.code || 'OUTCOME_UNAVAILABLE');
  return data;
}

export default function ReadingOutcome({ savedId, onChange }) {
  const [labelling, setLabelling, labellingReady] = useLabellingMode();
  const [state, setState] = useState({ outcome: null, counts: null, loaded: false });
  const [flags, setFlags] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [reload, setReload] = useState(0);
  // Blind only if labelling mode was already on when this article opened and its verdict has
  // never been shown on this device (list badge, plan, verdict strip or cloud analysis).
  const openedInLabelling = useRef(false);
  // The preference is per signed-in user and only readable once the scope resolved (§3.7): take the
  // snapshot for this article the first time it is known, never again for a later manual toggle.
  const snapshotFor = useRef(null);
  useEffect(() => {
    if (!labellingReady || snapshotFor.current === savedId) return;
    snapshotFor.current = savedId;
    openedInLabelling.current = labelling;
  }, [labellingReady, labelling, savedId]);
  // A response for an article that is no longer open must not reach the panel (it would reveal
  // the next article's verdict early).
  const openId = useRef(savedId);
  useEffect(() => { openId.current = savedId; return () => { openId.current = null; }; }, [savedId]);

  const apply = (data) => {
    setState({ outcome: data.outcome, counts: data.counts, loaded: true });
    setFlags(data.outcome?.after_flags || []);
    onChange?.(data.outcome);
  };
  useEffect(() => {
    let live = true;
    if (snapshotFor.current !== savedId) openedInLabelling.current = false; // until the preference is known
    setState({ outcome: null, counts: null, loaded: false, failed: false }); setError(null);
    // An unreadable record is not an unlabelled article: offer a retry, never fresh labels.
    call({ action: 'get', saved_id: savedId }).then((d) => live && apply(d)).catch(() => live && setState((s) => ({ ...s, failed: true })));
    return () => { live = false; };
  }, [savedId, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = async (body) => {
    const id = savedId;
    const current = () => openId.current === id;
    setBusy(true); setError(null);
    try { const data = await call({ saved_id: id, ...body }); if (current()) apply(data); }
    catch (e) {
      // An earlier attempt may have committed with its response lost: show what is stored.
      if (e.message === 'OUTCOME_BEFORE_IMMUTABLE') {
        try { const data = await call({ action: 'get', saved_id: id }); if (current()) apply(data); return; } catch { /* fall through */ }
      }
      if (!current()) return;
      setError('未保存，请重试。');
      // A failed flag edit must not leave an unsaved selection on screen.
      if (body.action === 'after' && state.outcome?.after_label) setFlags(state.outcome.after_flags || []);
    }
    finally { if (current()) setBusy(false); }
  };
  const o = state.outcome;
  const toggleFlag = (f) => {
    const next = flags.includes(f) ? flags.filter((x) => x !== f) : [...flags, f];
    setFlags(next);
    // With an outcome already saved, a flag change is saved immediately.
    if (o?.after_label) submit({ action: 'after', label: o.after_label, flags: next });
  };
  const blindNow = () => labelling && openedInLabelling.current && !wasVerdictSeen(savedId);

  return (
    <section aria-label="读前读后标注" aria-busy={busy} style={box}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <strong style={{ fontSize: 13 }}>{o?.before_label ? `读前：${label(BEFORE, o.before_label)}` : '读前判断'}</strong>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10, fontSize: 12, color: 'var(--text-muted, #8a97a8)' }}>
          {state.counts && <span>盲标成对 {state.counts.paired_blind} / 20</span>}
          <a href="/knowledge/outcomes" style={{ color: 'var(--primary, #4ecdc4)' }}>校准报告</a>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <input type="checkbox" checked={labelling} disabled={!labellingReady} onChange={(e) => setLabelling(e.target.checked)} /> 标注模式
          </label>
        </span>
      </div>
      {state.loaded && !o?.before_label && !o?.after_label && <div role="group" aria-label="读前判断" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {/* The before label is immutable and its `blind` flag depends on the per-user labelling mode:
            no submission until that preference is readable (design §3.7). */}
        {BEFORE.map(([k, text]) => <button key={k} type="button" disabled={busy || !labellingReady} style={chip(false)} onClick={() => submit({ action: 'before', label: k, blind: blindNow() })}>{text}</button>)}
        <span style={{ alignSelf: 'center', fontSize: 12, color: 'var(--text-muted, #8a97a8)' }}>{labelling ? '先判断，再看 Brain 结论' : '开启标注模式可在判断前隐藏 Brain 结论'}</span>
      </div>}
      {state.loaded && (o?.before_label || o?.after_label) && <div role="group" aria-label="读后结果" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
        <span style={{ fontSize: 12.5 }}>读后：</span>
        {AFTER.map(([k, text]) => <button key={k} type="button" disabled={busy} aria-pressed={o?.after_label === k} style={chip(o?.after_label === k)} onClick={() => submit({ action: 'after', label: k, flags })}>{text}</button>)}
        {FLAGS.map(([f, text]) => <button key={f} type="button" disabled={busy} aria-checked={flags.includes(f)} role="checkbox" style={chip(flags.includes(f))} onClick={() => toggleFlag(f)}>{text}</button>)}
      </div>}
      {state.loaded && tooQuick(o) && <p data-too-quick role="note" style={{ margin: 0, fontSize: 12.5, color: 'var(--text-muted, #8a97a8)' }}>
        读后结果距读前判断不足 1 分钟，这一对暂不计入校准。读完后再点一次读后结果即可计入。</p>}
      {!state.loaded && !state.failed && <span role="status" style={{ fontSize: 12 }}>正在读取标注…</span>}
      {state.failed && <p role="alert" style={{ margin: 0, fontSize: 12.5 }}>标注读取失败。 <button type="button" style={chip(false)} onClick={() => setReload((n) => n + 1)}>重试</button></p>}
      {error && <p role="alert" style={{ margin: 0, fontSize: 12.5 }}>{error}</p>}
    </section>
  );
}

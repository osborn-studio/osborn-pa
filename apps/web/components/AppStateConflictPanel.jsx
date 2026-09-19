'use client';
import { useEffect, useRef, useState } from 'react';
import styles from './AppStateDurable.module.css';
const statuses = { upcoming:'待完成', active:'进行中', done:'已完成', archived:'已归档', pending:'等待云端确认', conflict:'冲突', acknowledged:'云端已确认', blocked:'待核查', in_flight:'正在核对', resolved:'已处理' };
export function BusinessList({ value }) {
  if (!value?.length) return <p>空列表（0 项）</p>;
  return <ul>{value.map((item, index) => <li key={index}>
    <strong>{item.title || item.name || '未命名项目'}</strong>
    <div className={styles.fields}>
      {item.status && <span>状态：{statuses[item.status] || '待确认'} · </span>}
      {item.date && <span>目标日期：{item.date} · </span>}
      {item.nextReviewAt && <span>下次复盘：{item.nextReviewAt} · </span>}
      {item.importanceManual != null && <span>重要性：{item.importanceManual} · </span>}
      {item.urgencyManual != null && <span>紧急性：{item.urgencyManual} · </span>}
      {item.reviewCadenceDays != null && <span>复盘周期：{item.reviewCadenceDays} 天 · </span>}
      {item.note && <p>备注：{item.note}</p>}
      {item.importanceRationale && <p>重要性判断：{item.importanceRationale}</p>}
      {item.urgencyRationale && <p>紧急性判断：{item.urgencyRationale}</p>}
      {item.stakeholders?.length > 0 && <p>相关方：{item.stakeholders.map(s => typeof s === 'string' ? s : s.name || '相关方').join('、')}</p>}
    </div>
  </li>)}</ul>;
}
export default function AppStateConflictPanel({ controller, state, mode, onClose }) {
  const dialog = useRef(null), [selected, setSelected] = useState(state.decisionCandidateId ?? null);
  useEffect(() => {
    const previous = document.activeElement;
    const element = dialog.current;
    element.showModal?.();
    if (!element.open) element.setAttribute('open', '');
    element.querySelector('button')?.focus();
    if (mode === 'history') void controller.history(); else void controller.prepareResolution();
    return () => { element.close?.(); if (previous?.isConnected) previous.focus(); };
  }, [controller, mode]);
  const error = state.resolutionError;
  const uncertain = !!state.decisionInput && error !== 'RESOLUTION_STALE';
  const preview = state.preview;
  const selectedIndex = preview?.operations.findIndex(op => op.operationId === selected) ?? -1;
  const decide = async choice => { if (await controller.resolve(choice, selected)) onClose(); };
  return <dialog ref={dialog} className={styles.dialog} aria-label={mode === 'history' ? '处理历史' : '处理冲突'}
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <div className={styles.header}><h3>{mode === 'history' ? '处理历史' : '处理冲突'}</h3><button onClick={onClose}>关闭</button></div>
    {mode === 'history' ? <>
      <p>处理决定保存在本机；采用云端不代表原提交已被云端确认。</p>
      {state.historyError && <p role="alert">历史暂时无法读取，请重新打开。</p>}
      {!state.history.length && <p>暂无处理历史</p>}
      {state.history.map((entry, index) => <section key={entry.resolutionId} className={styles.candidate}>
        <h4>处理 {index + 1} · {entry.choice === 'cloud' ? '采用云端' : '保留本机并重新提交'} · 影响 {entry.operations.length} 份候选</h4>
        <div className={styles.compare}><section><h4>当时展示的云端</h4><BusinessList value={entry.cloud?.value} /></section>
          <section><h4>原本机候选（全部）</h4>{entry.operations.map((op, i) => <div className={styles.candidate} key={op.operationId}><strong>候选 {i + 1}</strong><BusinessList value={op.value} /></div>)}</section></div>
        {entry.replacement && <section><h4>重新提交：{statuses[entry.replacement.status] || '待核查'}</h4><BusinessList value={entry.replacement.value} /></section>}
      </section>)}
    </> : <>
      <p>整份列表会一起处理。请比较全部候选后选择；未提交的表单不在候选中。</p>
      {state.resolutionBusy && <p role="status">正在核对…</p>}
      {state.decisionInput && <p>已提交决定：{state.decisionInput.choice === 'cloud' ? '采用云端' : '保留本机并重新提交'}。结果确认前保持同一决定。</p>}
      {error && <p role="alert" className={styles.warning}>{error === 'RESOLUTION_STALE' ? '内容已更新。选择已保留，请重新读取完整对照后再次确认。'
        : error === 'RESOLUTION_UNCERTAIN' ? '仍有提交结果不明，无法作出处理决定。请核查原提交。'
          : error === 'DECISION_UNCERTAIN' ? '处理结果未确认。请重试同一决定，暂时不能更换选择。' : '无法读取最新对照，请重试。'}</p>}
      {preview && <>
        <p><strong>本次影响全部 {preview.operations.length} 份本机候选</strong> · 当前选择：{!selected ? '尚未选择本机候选' : selectedIndex >= 0 ? `候选 ${selectedIndex + 1}` : '原选择不在本次对照中，请重新选择'}</p>
        <div className={styles.compare}>
          <section><h4>本次读取的云端列表</h4><BusinessList value={preview.cloud?.value} /></section>
          <section><h4>本机候选（全部）</h4>{preview.operations.map((op, index) => <div className={styles.candidate} key={op.operationId}>
            <label><input type="radio" name="local-candidate" disabled={uncertain || state.resolutionBusy} checked={selected === op.operationId} onChange={() => setSelected(op.operationId)} />候选 {index + 1} · {statuses[op.status] || '待核查'} · {op.value.length} 项</label>
            <BusinessList value={op.value} />
          </div>)}</section>
        </div>
      </>}
      <div className={styles.actions}>
        {uncertain ? <button disabled={state.resolutionBusy} onClick={() => decide()}>重试同一决定</button> : <>
          <button disabled={state.resolutionBusy} onClick={() => controller.prepareResolution()}>重新读取对照</button>
          <button disabled={!preview || !!error || state.resolutionBusy} onClick={() => decide('cloud')}>采用云端</button>
          <button disabled={!preview || !preview.operations.some(op => op.operationId === selected) || !!error || state.resolutionBusy} onClick={() => decide('local')}>保留本机并重新提交</button>
        </>}
        {error === 'RESOLUTION_UNCERTAIN' && <button onClick={() => controller.retry()}>核查原提交</button>}
      </div>
    </>}
  </dialog>;
}

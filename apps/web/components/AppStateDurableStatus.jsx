'use client';
import { useState } from 'react';
import AppStateUpgradeCandidates from './AppStateUpgradeCandidates';
import AppStateCandidate from './AppStateCandidate';
import AppStateConflictPanel, { BusinessList } from './AppStateConflictPanel';
import styles from './AppStateDurable.module.css';
const labels = {
  loading:'正在读取本机与云端…', current:'已读取当前云端', 'saving-local':'正在保存到本机…',
  pending:'本机已保存，等待云端确认', reconciling:'本机已保存，响应未确认／正在核对',
  acknowledged:'云端已确认，已读取当前云端', 'acknowledged-read-failed':'云端已确认；当前云端读取失败',
  conflict:'本机候选已保留，需要处理冲突', blocked:'本机候选已保留，提交被阻止，请核查',
  'storage-failed':'本机保存失败，输入已保留，请重试', 'identity-unavailable':'身份暂时无法验证，云端操作已暂停',
  'read-failed':'当前云端读取失败；缓存不能确认云端现状',
};
export default function AppStateDurableStatus({ durable }) {
  const [mode, setMode] = useState(null);
  if (!durable.enabled) return null;
  const { state, controller } = durable;
  const upgrade = state.operations?.some(op => op.status === 'blocked' && op.reason === 'UPGRADE_REQUIRED');
  return <div className={styles.status}>
    <p role="status" aria-live="polite" aria-atomic="true">{state.retryExhausted && state.status === 'reconciling'
      ? '本机已保存，响应未确认；自动核查已暂停，请重新核查' : labels[state.status] || '正在核对状态'}</p>
    {state.recovery ? <button disabled={state.busy} onClick={() => controller.retryLocal()}>重试本机保存</button>
      : !upgrade && <button disabled={state.busy || state.resolutionBusy || !!state.decisionInput} onClick={() => controller.retry()}>重新核查</button>}
    {(state.operations?.some(op => op.status === 'conflict') || state.decisionInput) && <button onClick={() => setMode('conflict')}>处理冲突</button>}
    <button onClick={() => setMode('history')}>处理历史</button>
    {upgrade && <AppStateUpgradeCandidates operations={state.operations} isCurrent={controller.isCurrent} />}
    {upgrade && state.recovery && <AppStateCandidate value={state.recovery.value} isCurrent={controller.isCurrent} label="尚未提交到本机的更改（仅当前页面）" />}
    {state.recovery && <details><summary>尚未保存的更改</summary><BusinessList value={state.recovery.value} /></details>}
    <small>{state.localProjection ? "当前显示本机提交的列表候选" : "当前显示云端读取的列表"}</small>
    {state.localReadFailed && <small>本机提交已完成，但列表复查失败；请重新核查后继续编辑。</small>}
    {state.updateVersion > 0 && <small>列表有更新；正在输入的表单已保留，提交时仍核对原先所见版本。</small>}
    <small>本机已保存的提交可在重新打开后恢复；未提交草稿仅在当前页面会话中暂存，刷新、关闭页面或退出登录会清除。</small>
    {mode && <AppStateConflictPanel controller={controller} state={state} mode={mode} onClose={() => setMode(null)} />}
  </div>;
}

'use client';
import { useId, useState } from 'react';
import AppStateCandidate from './AppStateCandidate';
import { upgradeMessage } from './AppStateUpgradeGuidance';
import styles from './AppStateDurable.module.css';
export default function AppStateUpgradeCandidates({ operations, isCurrent }) {
  const [selected, setSelected] = useState(null), group = useId();
  const candidates = operations.filter(op => !['resolved', 'acknowledged'].includes(op.status));
  if (!isCurrent() || !candidates.some(op => op.reason === 'UPGRADE_REQUIRED')) return null;
  const candidate = candidates.find(op => op.operationId === selected);
  return <section className={styles.candidate} aria-label="升级受阻候选">
    <p role="status">{upgradeMessage}</p>
    <p>以下候选已提交到本机，尚未获云端确认。原提交已停止自动发送，请复制所选候选并联系维护者取得兼容版本。</p>
    {candidates.map((op, index) => <label key={op.operationId}>
      <input type="radio" name={group} checked={selected === op.operationId}
        onChange={() => { if (isCurrent()) setSelected(op.operationId); }} />
      候选 {index + 1} · {op.reason === 'UPGRADE_REQUIRED' ? '需要兼容版本' : '等待处理'} · {op.value.length} 项
    </label>)}
    {candidate ? <AppStateCandidate key={candidate.operationId} value={candidate.value} isCurrent={isCurrent} label="所选本机已提交候选" />
      : <p>请选择一份候选以查看和复制完整内容。</p>}
  </section>;
}

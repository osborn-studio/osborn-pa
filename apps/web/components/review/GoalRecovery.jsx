'use client';
import GoalPreview, { GoalSource, GOAL_HORIZONS } from './GoalPreview.jsx';
import { canArchiveGoalFailure, goalFailure } from '../../lib/review/goal-intents.js';
import styles from './goal-confirmation.module.css';
export default function GoalRecovery({ goals }) {
  return <section aria-label="目标确认恢复">
    {goals.error && <p role="alert" className={styles.panel}>{goals.error}</p>}
    {goals.records.length > 0 && <h2 style={{ fontSize: 15 }}>目标确认记录</h2>}
    {goals.records.map(record => {
      const { payload } = record, confirmed = record.state === 'confirmed', archived = record.state === 'archived';
      return <article key={payload.review_id} className={styles.panel} aria-label={`目标确认记录：${payload.goal.text}`}>
        <strong>{payload.goal.text}</strong>
        <span>{GOAL_HORIZONS.find(([value]) => value === payload.goal.column)?.[1] || payload.goal.column}</span>
        <GoalSource source={record.source} pin={payload.pin} />
        <p role="status">{confirmed ? '目标已创建，确认回执已保存在本机。' : archived ? '记录已归档，原始记录保留在本机，清除网站数据会删除这些记录。若要新建目标，请另行点击准备并重新确认。' : '待核实的确认记录：可能已创建目标。内容已锁定；不会自动重试。'}</p>
        {(goals.messages[payload.review_id] || (!archived && !confirmed && record.failure)) && <p role="alert">{goals.messages[payload.review_id] || goalFailure({ message: record.failure.code })}</p>}
        <a href="/workspace?view=board">检查目标看板</a>
        <details><summary>查看原始确认记录</summary><pre className={styles.evidence}>{JSON.stringify(payload, null, 2)}</pre>{confirmed && <p>目标 ID：{record.receipt.goal.id}</p>}</details>
        {(record.history?.length > 0 || archived) && <details><summary>查看已归档确认记录</summary><pre className={styles.evidence}>{JSON.stringify(archived ? [...(record.history || []), { ...record, history: undefined }] : record.history, null, 2)}</pre></details>}
        {!confirmed && !archived && <button className={styles.button} disabled={goals.sending[payload.review_id]} onClick={() => goals.retry(record)}>{goals.sending[payload.review_id] ? '正在确认…' : '使用同一记录重试'}</button>}
        {!confirmed && !archived && canArchiveGoalFailure(record.failure?.code) && <button className={styles.button} disabled={goals.sending[payload.review_id]} onClick={() => goals.archive(record)}>归档此记录以便重新准备</button>}
        {archived && <>
          <p>仅开放新的目标准备。旧窗口中已发出的请求仍可能完成，因此此复盘的其他操作继续停用；服务端回执确保不会重复创建目标。</p>
          <GoalPreview key={payload.intent_uuid} item={{ id: payload.review_id, source_id: payload.knowledge_id }} disabled={!goals.ready || goals.sending[payload.review_id]}
            onConfirm={(draft, source) => goals.confirm(draft, source, payload.intent_uuid)} />
        </>}
      </article>;
    })}
  </section>;
}

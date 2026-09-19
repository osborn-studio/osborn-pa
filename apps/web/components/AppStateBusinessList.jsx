'use client';
import styles from './AppStateDurable.module.css';
const statuses = { upcoming:'待完成', active:'进行中', done:'已完成', archived:'已归档', pending:'等待云端确认', conflict:'冲突', acknowledged:'云端已确认', blocked:'待核查', in_flight:'正在核对', resolved:'已处理' };
export default function BusinessList({ value }) {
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

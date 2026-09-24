'use client';
import AppStateCandidate from './AppStateCandidate';
import styles from './AppStateDurable.module.css';
export const upgradeMessage = '云端保存被拒绝：需要支持新版保存功能的兼容版本。';
export default function AppStateUpgradeGuidance({ account, value, moduleName }) {
  if (!account?.isCurrent()) return null;
  return <div className={styles.status}>
    <p role="status">{moduleName} · {upgradeMessage}</p>
    <small>已暂停此会话的自动云端保存。请先查看并复制候选，再联系维护者取得兼容版本。</small>
    <small>下方内容仅在当前页面可见，尚未获云端确认；无法保证已保存到本机。刷新、关闭或切换账号可能丢失未保存内容。</small>
    <AppStateCandidate value={value} isCurrent={account.isCurrent} />
  </div>;
}

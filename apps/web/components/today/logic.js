// components/today/logic.js — Today 首屏的纯选择逻辑，独立文件以便
// vitest 直接 import（TodayView.jsx 经 components/lib.js 带入 JSX 图标，
// 与 date-utils.js 分离的原因相同）。

/** 推荐三件事：today 列未完成优先（in_progress 置顶），不足补 this_week。 */
export function pickFocusThree(goals) {
  const alive = (goals || []).filter((g) => !g.done && !g.archived);
  const rank = (g) => (g.status === 'in_progress' ? 0 : 1);
  const byCol = (col) =>
    alive
      .filter((g) => g.column === col)
      .sort((a, b) => rank(a) - rank(b) || (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  return [...byCol('today'), ...byCol('this_week')].slice(0, 3);
}

/** Resume 卡片素材：最近更新的进行中目标。 */
export function pickResumeGoal(goals) {
  return (
    (goals || [])
      .filter((g) => !g.done && !g.archived && g.status === 'in_progress')
      .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''))[0] || null
  );
}

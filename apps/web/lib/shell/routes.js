// R04.01: client-safe information architecture, not a router or API permission.
// Sources: app/**/page.*, AppHeaderNav, BottomNav, TideCalendar's URL reader.
// Labels are plain text. Future renderers may supply an optional text badge;
// render labels/badges as text nodes, never HTML, and use ariaLabel on controls.
const item = (id, label, href, aliases = [], extra = {}) => Object.freeze({
  id, label, ariaLabel: label, href, aliases: Object.freeze(aliases), ...extra,
});
const group = (id, label, items) => Object.freeze({
  id, label, ariaLabel: label, items: Object.freeze(items),
});

export const NAVIGATION_GROUPS = Object.freeze([
  group('today', '今日', [item('today', '今日简报', '/today', ['/morning'])]),
  group('action', '行动', [
    item('workspace', '工作台', '/workspace', ['/', '/workspace?view=workspace']),
    item('goal', '目标', '/goal', ['/workspace?view=board']),
    item('calendar', '日程', '/calendar', ['/workspace?view=schedule']),
    item('priority', '轻重缓急', '/workspace?view=priority', ['/workspace?view=gantt']),
    item('matrix', '要事矩阵', '/workspace?view=matrix'),
  ]),
  group('knowledge', '知识', [
    item('knowledge', '知识库', '/knowledge'),
    // Owner-only today: /api/brain-reading answers FEATURE_UNAVAILABLE to every other account.
    item('brain-reading', '今日阅读', '/knowledge/today', [], { requiresCapability: 'brain-reading' }),
    item('reading-outcomes', '读前读后校准', '/knowledge/outcomes'),
    // Implemented, but its existing independent server/API rollout still applies.
    item('reader', '知识读器', '/knowledge/reader', [], { requiresCapability: 'knowledge-reader-v2' }),
  ]),
  group('more', '更多', [
    item('diary', '日记', '/workspace?view=diary'),
    item('summary', '每日摘要', '/summary'),
    item('review', '复盘与待我判断', '/review', ['/review?lane=knowledge', '/review?lane=execution']),
    item('radar', '战略雷达', '/strategic-radar'),
    item('health', '健康工作台', '/today/health'),
    item('account', '设置', '/settings', ['/settings/account', '/settings/channels', '/settings/users', '/settings/agents']),
    item('sources', '来源授权与费用', '/settings/sources', [], { requiresCapability: 'knowledge-source-settings' }),
    item('clipper', '剪藏设置', '/settings/clipper'),
    // Owner-only; the page and /api/llm-config recheck the owner session server-side.
    item('llm', '大语言模型', '/settings/llm', [], { requiresCapability: 'llm-settings' }),
    item('portal', 'Agent 文档门户', '/portal'),
    item('clip', '快速剪藏', '/clip'),
  ]),
]);

// No href for proposed PA or existing in-place actions. A future shell must
// bind search/settings callbacks before presenting them as available actions.
export const SHELL_CAPABILITIES = Object.freeze([
  Object.freeze({ id: 'pa', label: 'PA', ariaLabel: 'PA 尚未开放', available: false, reason: 'not-implemented' }),
  Object.freeze({ id: 'search', label: '搜索', ariaLabel: '搜索', kind: 'action', requiresBinding: true }),
  Object.freeze({ id: 'settings', label: '设置与集成', ariaLabel: '设置与集成', kind: 'action', requiresBinding: true }),
]);

// Query values are the actual TideCalendar vocabulary, not proposed routes.
export const WORKSPACE_VIEWS = Object.freeze(Object.fromEntries([
  ['workspace', 'workspace', 'workspace'], ['board', 'board', 'goal'],
  ['schedule', 'schedule', 'calendar'], ['priority', 'priority', 'priority'],
  ['matrix', 'matrix', 'matrix'], ['diary', 'diary', 'diary'],
  ['gantt', 'priority', 'priority'],
].map(([query, view, leafId]) => [query, Object.freeze({ view, leafId })])));

/**
 * Return one active group and leaf, or null for an unknown/non-local URL.
 * Pass the existing pathname + search + hash. The returned href is the exact
 * input: consumers must retain it for deep links/return context. Group/leaf
 * selection never redirects, replaces history, or rebuilds a URL from a tab.
 */
export function resolveNavigation(href) {
  if (typeof href !== 'string' || !href.startsWith('/') || href.startsWith('//')
    || /[\\\s\u0000-\u001f\u007f]/.test(href) || /%(?![\da-f]{2})/i.test(href)) return null;
  let url;
  try { url = new URL(href, 'https://navigation.invalid'); } catch { return null; }
  // Do not let URL parser normalization turn dot-segment input into a page.
  if (url.pathname !== href.split(/[?#]/, 1)[0]) return null;
  const path = url.pathname.replace(/\/$/, '') || '/';
  let leafId;
  if (path === '/workspace' || path === '/') {
    // TideCalendar uses get() (first value); root's server page rejects arrays.
    const values = url.searchParams.getAll('view');
    const view = path === '/' && values.length > 1 ? null : values[0];
    leafId = Object.hasOwn(WORKSPACE_VIEWS, view) ? WORKSPACE_VIEWS[view].leafId : 'workspace';
  } else {
    // Exact page segments prevent /today/health, /todayish, /goalpost collisions.
    for (const section of NAVIGATION_GROUPS) {
      const leaf = section.items.find(entry => [entry.href, ...entry.aliases]
        .some(link => link.split(/[?#]/, 1)[0] === path));
      if (leaf) { leafId = leaf.id; break; }
    }
  }
  const section = NAVIGATION_GROUPS.find(entry => entry.items.some(leaf => leaf.id === leafId));
  return section ? { groupId: section.id, leafId, href } : null;
}

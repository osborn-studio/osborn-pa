// __tests__/workspace-projects-diary-entries.test.js
// Guard the 2026-05-28 shell navigation contract:
//   * module surfaces live in the title-row navigator and are also mirrored
//     in the top-right tools so standalone routes do not trap the user.
//   * title-row order is 日程 / 工作台 / 目标 / 轻重缓急 / 要事矩阵.
//   * header order starts 晨间要事 / 日程 / 工作台 / 目标 / 轻重缓急 / 要事矩阵
//     and ends 搜索 / 知识库 / 每日摘要 / 设置.
//   * diary remains a global header tool and still opens through ?view=diary.
//   * legacy ?view=gantt links map to the new 轻重缓急 surface.

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const TIDE = readFileSync(resolve(__dirname, '..', 'components/TideCalendar.jsx'), 'utf-8');
// 2026-07-12 Task 2 — the top-right link cluster moved to AppHeaderNav.jsx.
const APP_HEADER_NAV = readFileSync(resolve(__dirname, '..', 'components/AppHeaderNav.jsx'), 'utf-8');

describe('TideCalendar top-right header tools', () => {
  // Combined source: TideCalendar's <header> shell + AppHeaderNav's link cluster.
  const headerBlock = (TIDE.match(/<header[\s\S]*?<\/header>/)?.[0] || '') + '\n' + APP_HEADER_NAV;

  it('keeps the module shortcuts in the header', () => {
    // 2026-07-12 Task 2 — 晨间要事 removed as a header entry; 今日简报 (/today)
    // is the new lead entry and 战略雷达 (/strategic-radar) is a persistent
    // top-right entry alongside the workspace surfaces.
    expect(headerBlock).toMatch(/href=["']\/today["'][^>]*aria-label=["']今日简报["']/);
    expect(headerBlock).toMatch(/href=["']\/calendar["'][^>]*aria-label=["']日程["']/);
    expect(headerBlock).toMatch(/href=["']\/workspace["'][^>]*aria-label=["']工作台["']/);
    expect(headerBlock).toMatch(/href=["']\/goal["'][^>]*aria-label=["']目标["']/);
    expect(headerBlock).toMatch(/href=["']\/workspace\?view=priority["'][^>]*aria-label=["']轻重缓急["']/);
    expect(headerBlock).toMatch(/href=["']\/workspace\?view=matrix["'][^>]*aria-label=["']要事矩阵["']/);
    expect(headerBlock).toMatch(/href=["']\/strategic-radar["'][^>]*aria-label=["']战略雷达["']/);
  });

  it('has removed the /morning header anchor entirely (no CSS-hidden anchor)', () => {
    expect(headerBlock).not.toMatch(/href=["']\/morning["']/);
    expect(headerBlock).not.toMatch(/aria-label=["']晨间要事["']/);
  });

  it('keeps the requested global tools in the header', () => {
    expect(headerBlock).toMatch(/aria-label=["']设置["']/);
    expect(headerBlock).toMatch(/aria-label=["']搜索["']/);
    expect(headerBlock).toMatch(/href=["']\/knowledge["'][^>]*aria-label=["']知识库["']/);
    expect(headerBlock).toMatch(/href=["']\/summary["'][^>]*aria-label=["']每日摘要["']/);
    expect(headerBlock).toMatch(/href=["']\/workspace\?view=diary["'][^>]*aria-label=["']日记["']/);
  });

  it('orders module shortcuts and global utilities in the requested sequence', () => {
    // 2026-07-12 Task 2 — new order:
    //   Today → Schedule → Workspace → Goal → Priority → Matrix →
    //   Search → Knowledge → Summary → Radar → Settings
    const todayIdx = headerBlock.indexOf('aria-label="今日简报"');
    const scheduleIdx = headerBlock.indexOf('aria-label="日程"');
    const workspaceIdx = headerBlock.indexOf('aria-label="工作台"');
    const goalIdx = headerBlock.indexOf('aria-label="目标"');
    const priorityIdx = headerBlock.indexOf('aria-label="轻重缓急"');
    const matrixIdx = headerBlock.indexOf('aria-label="要事矩阵"');
    const searchIdx = headerBlock.indexOf('aria-label="搜索"');
    const knowledgeIdx = headerBlock.indexOf('aria-label="知识库"');
    const summaryIdx = headerBlock.indexOf('aria-label="每日摘要"');
    const radarIdx = headerBlock.indexOf('aria-label="战略雷达"');
    const settingsIdx = headerBlock.indexOf('aria-label="设置"');
    expect(todayIdx).toBeGreaterThan(-1);
    expect(scheduleIdx).toBeGreaterThan(todayIdx);
    expect(workspaceIdx).toBeGreaterThan(scheduleIdx);
    expect(goalIdx).toBeGreaterThan(workspaceIdx);
    expect(priorityIdx).toBeGreaterThan(goalIdx);
    expect(matrixIdx).toBeGreaterThan(priorityIdx);
    expect(searchIdx).toBeGreaterThan(matrixIdx);
    expect(knowledgeIdx).toBeGreaterThan(searchIdx);
    expect(summaryIdx).toBeGreaterThan(knowledgeIdx);
    expect(radarIdx).toBeGreaterThan(summaryIdx);
    expect(settingsIdx).toBeGreaterThan(radarIdx);
  });

  it('keeps Settings as the rightmost header control', () => {
    // 2026-07-12 Task 2 — Settings lives inside AppHeaderNav now. It must be
    // the last <I.*> icon rendered so it stays visually rightmost.
    const iconRefs = APP_HEADER_NAV.match(/<I\.\w+/g) || [];
    expect(iconRefs.length).toBeGreaterThan(0);
    expect(iconRefs[iconRefs.length - 1]).toBe('<I.Gear');
  });
});

describe('TideCalendar shared secondary module menu', () => {
  it('defines one shared five-item secondary module nav', () => {
    expect(TIDE).toMatch(/const MODULE_NAV_ITEMS = \[/);
    expect(TIDE).toMatch(/MODULE_NAV_ITEMS[\s\S]*?label: "日程"[\s\S]*?label: "工作台"[\s\S]*?label: "目标"[\s\S]*?label: "轻重缓急"[\s\S]*?label: "要事矩阵"/);
  });

  it('uses the shared secondary nav on shell, schedule, and goal surfaces', () => {
    expect(TIDE).toMatch(/const renderModuleNav = \(activeKey\) =>/);
    expect(TIDE).toMatch(/\{isGoalSurface && \([\s\S]*?renderModuleNav\("board"\)/);
    expect(TIDE).toMatch(/\{isCalendarSurface && \([\s\S]*?renderModuleNav\("schedule"\)/);
    expect(TIDE).toMatch(/\{isShellSurface && \([\s\S]*?renderModuleNav\(view\)/);
  });

  it('removes the old local Goal Skill two-item submenu', () => {
    expect(TIDE).not.toMatch(/aria-label=["']目标视图["']/);
    expect(TIDE).not.toMatch(/label: "目标看板"/);
    expect(TIDE).not.toMatch(/const \[goalMode, setGoalMode\]/);
  });
});

describe('TideCalendar shell title-row navigator', () => {
  it('lists the five peer modules in the requested order', () => {
    const navBlock = TIDE.match(/const MODULE_NAV_ITEMS = \[[\s\S]*?\];/)?.[0] || '';
    const scheduleIdx = navBlock.indexOf('label: "日程"');
    const workspaceIdx = navBlock.indexOf('label: "工作台"');
    const boardIdx = navBlock.indexOf('label: "目标"');
    const priorityIdx = navBlock.indexOf('label: "轻重缓急"');
    const matrixIdx = navBlock.indexOf('label: "要事矩阵"');

    expect(scheduleIdx).toBeGreaterThan(-1);
    expect(workspaceIdx).toBeGreaterThan(scheduleIdx);
    expect(boardIdx).toBeGreaterThan(workspaceIdx);
    expect(priorityIdx).toBeGreaterThan(boardIdx);
    expect(matrixIdx).toBeGreaterThan(priorityIdx);
  });
});

describe('TideCalendar shell surface mounts', () => {
  it('mounts 轻重缓急 and 要事矩阵 as separate shell surfaces', () => {
    expect(TIDE).toMatch(/view === ["']priority["'][\s\S]*?renderGoalPrioritySurface\(\)/);
    expect(TIDE).toMatch(/view === ["']matrix["'][\s\S]*?<ProjectPriorityMatrix\s*\/>/);
    expect(TIDE).not.toMatch(/const \[priorityMode, setPriorityMode\]/);
    expect(TIDE).not.toMatch(/renderPrioritySurface/);
  });
});

describe('TideCalendar reads ?view= from URL on shell mount', () => {
  it('defines a whitelist for the current shell views plus the legacy gantt alias', () => {
    expect(TIDE).toMatch(/const SHELL_VIEW_VALUES\s*=\s*new Set\(\[/);
    expect(TIDE).toMatch(/SHELL_VIEW_VALUES[\s\S]*?schedule[\s\S]*?workspace[\s\S]*?board[\s\S]*?priority[\s\S]*?matrix[\s\S]*?diary[\s\S]*?gantt/);
  });

  it('maps legacy ?view=gantt to the new priority surface', () => {
    const block = TIDE.match(/function readShellViewFromUrl[\s\S]*?\n\}/)?.[0] || '';
    expect(block).toMatch(/if \(v === ["']gantt["']\) return ["']priority["']/);
  });

  it('guards against SSR and arbitrary view-param injection', () => {
    const block = TIDE.match(/function readShellViewFromUrl[\s\S]*?\n\}/)?.[0] || '';
    expect(block).toMatch(/typeof window === ["']undefined["']/);
    expect(block).toMatch(/SHELL_VIEW_VALUES\.has\(v\)/);
  });

  it('shell surface initialView prefers ?view= over the default "workspace"', () => {
    expect(TIDE).toMatch(/\(readShellViewFromUrl\(\)\s*\|\|\s*["']workspace["']\)/);
  });
});

describe('Home link compatibility', () => {
  it('top-left house link is still there', () => {
    expect(TIDE).toMatch(/<a href=["']\/["'][^>]*aria-label=["']主页["'][^>]*>\s*<I\.Home\s*\/>/);
  });
});

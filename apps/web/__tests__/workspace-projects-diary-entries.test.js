// __tests__/workspace-projects-diary-entries.test.js
// Guard the 2026-05-28 shell navigation contract:
//   * module surfaces live in the title-row navigator and are also mirrored
//     in the top-right tools so standalone routes do not trap the user.
//   * title-row order is 日程 / 工作台 / 目标 / 轻重缓急 / 要事矩阵.
//   * diary remains a global header tool and still opens through ?view=diary.
//   * legacy ?view=gantt links map to the new 轻重缓急 surface.

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const TIDE = readFileSync(resolve(__dirname, '..', 'components/TideCalendar.jsx'), 'utf-8');

describe('TideCalendar top-right header tools', () => {
  const headerBlock = TIDE.match(/<header[\s\S]*?<\/header>/)?.[0] || '';

  it('keeps the six module shortcuts in the header', () => {
    expect(headerBlock).toMatch(/href=["']\/calendar["'][^>]*aria-label=["']日程["']/);
    expect(headerBlock).toMatch(/href=["']\/["'][^>]*aria-label=["']工作台["']/);
    expect(headerBlock).toMatch(/href=["']\/morning["'][^>]*aria-label=["']晨间要事["']/);
    expect(headerBlock).toMatch(/href=["']\/goal["'][^>]*aria-label=["']目标["']/);
    expect(headerBlock).toMatch(/href=["']\/\?view=priority["'][^>]*aria-label=["']轻重缓急["']/);
    expect(headerBlock).toMatch(/href=["']\/\?view=matrix["'][^>]*aria-label=["']要事矩阵["']/);
  });

  it('keeps the requested global tools in the header', () => {
    expect(headerBlock).toMatch(/aria-label=["']设置["']/);
    expect(headerBlock).toMatch(/aria-label=["']搜索["']/);
    expect(headerBlock).toMatch(/href=["']\/knowledge["'][^>]*aria-label=["']知识库["']/);
    expect(headerBlock).toMatch(/href=["']\/summary["'][^>]*aria-label=["']每日摘要["']/);
    expect(headerBlock).toMatch(/href=["']\/\?view=diary["'][^>]*aria-label=["']日记["']/);
  });

  it('orders module shortcuts before global utilities', () => {
    const scheduleIdx = headerBlock.indexOf('aria-label="日程"');
    const matrixIdx = headerBlock.indexOf('aria-label="要事矩阵"');
    const settingsIdx = headerBlock.indexOf('aria-label="设置"');
    expect(scheduleIdx).toBeGreaterThan(-1);
    expect(matrixIdx).toBeGreaterThan(scheduleIdx);
    expect(settingsIdx).toBeGreaterThan(matrixIdx);
  });
});

describe('TideCalendar shell title-row navigator', () => {
  it('lists the five peer modules in the requested order', () => {
    const navBlock = TIDE.match(/<nav style=\{S\.nav\}[\s\S]*?<\/nav>/)?.[0] || '';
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

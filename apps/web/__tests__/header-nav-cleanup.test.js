// __tests__/header-nav-cleanup.test.js
// Coverage for the 2026-05-16 header navigation cleanup
// (design doc 27_HEADER_NAV_CLEANUP_DESIGN.md).
//
// Two slices:
//   1. Shared I.Home icon exists in lib.js
//   2. TideCalendar / /summary / /portal all use a house icon for
//      "return to home"; TideCalendar's top-right header keeps module
//      shortcuts plus global tools so standalone routes stay navigable.

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(resolve(__dirname, '..', rel), 'utf-8');

const LIB = read('components/lib.js');
const TIDE = read('components/TideCalendar.jsx');
const SUMMARY = read('app/summary/page.js');
const PORTAL = read('app/portal/page.js');
const KNOWLEDGE = read('app/knowledge/page.js');
// 2026-07-04 PR9: knowledge page split — its local icon set moved to
// components/knowledge/icons.jsx (still page-scoped, not shared lib.js).
const KNOWLEDGE_ICONS = read('components/knowledge/icons.jsx');

const HOUSE_PATH = 'M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z';

describe('Shared I.Home icon in lib.js', () => {
  it('I.Home is defined as a JSX function', () => {
    expect(LIB).toMatch(/Home\s*:\s*\(\)\s*=>\s*<svg/);
  });

  it('uses the canonical house SVG path', () => {
    expect(LIB).toContain(HOUSE_PATH);
  });

  it('renders at 16×16 with strokeWidth 2 (parity with sibling icons like Sun/Board/Cal)', () => {
    const homeBlock = LIB.match(/Home\s*:\s*\(\)\s*=>\s*<svg[^>]+>/)?.[0] || '';
    expect(homeBlock).toMatch(/width="16"[\s\S]*height="16"[\s\S]*strokeWidth="2"/);
  });
});

describe('TideCalendar — top-LEFT persistent home link', () => {
  it('has <a href="/"><I.Home /></a> with aria-label="主页" in the header', () => {
    expect(TIDE).toMatch(/<a href=["']\/["'][^>]*title=["']主页["'][^>]*aria-label=["']主页["'][^>]*>\s*<I\.Home\s*\/>\s*<\/a>/);
  });

  it('the home link is placed BEFORE the avatar (top-left first child)', () => {
    const homeIdx = TIDE.indexOf('<I.Home');
    const avatarIdx = TIDE.indexOf('avatars/osborn.png');
    expect(homeIdx).toBeGreaterThan(-1);
    expect(avatarIdx).toBeGreaterThan(-1);
    expect(homeIdx).toBeLessThan(avatarIdx);
  });

  it('avatar still links to /portal (no regression)', () => {
    expect(TIDE).toMatch(/<a href=["']\/portal["'][^>]*>\s*<img[^>]*avatars\/osborn\.png/);
  });
});

describe('TideCalendar — top-RIGHT module shortcuts and global tools', () => {
  it('NO more `isShellSurface ?` ternary wrapping module links', () => {
    // Match the OLD problem pattern: `isShellSurface ? ( ... <I.Sun ... ) : ( ... <I.Wave ... )`
    expect(TIDE).not.toMatch(/isShellSurface\s*\?\s*\(\s*<>\s*\n[\s\S]*?<I\.Sun/);
  });

  it('Sun / Cal / Wave / Board module links are present in the header', () => {
    const headerBlock = TIDE.match(/<header[\s\S]*?<\/header>/)?.[0] || '';
    expect(headerBlock).toMatch(/href=["']\/morning["'][^>]*aria-label=["']晨间要事["']/);
    expect(headerBlock).toMatch(/href=["']\/calendar["'][^>]*aria-label=["']日程["']/);
    // 2026-07-04 — `/` redirects to Today; 工作台 links to /workspace directly.
    expect(headerBlock).toMatch(/href=["']\/workspace["'][^>]*aria-label=["']工作台["']/);
    expect(headerBlock).toMatch(/href=["']\/goal["'][^>]*aria-label=["']目标["']/);
  });

  it('the I.Wave back-fallback link is gone (top-left house replaces it)', () => {
    expect(TIDE).not.toMatch(/<a href=["']\/["'][^>]*title=["']OSBORN PA Shell["']/);
  });

  it('every retained header shortcut carries aria-label for screen readers', () => {
    const headerBlock = TIDE.match(/<header[\s\S]*?<\/header>/)?.[0] || '';
    expect(headerBlock).toMatch(/aria-label=["']日程["']/);
    expect(headerBlock).toMatch(/aria-label=["']工作台["']/);
    expect(headerBlock).toMatch(/aria-label=["']晨间要事["']/);
    expect(headerBlock).toMatch(/aria-label=["']目标["']/);
    expect(headerBlock).toMatch(/aria-label=["']轻重缓急["']/);
    expect(headerBlock).toMatch(/aria-label=["']要事矩阵["']/);
    expect(headerBlock).toMatch(/aria-label=["']设置["']/);
    expect(headerBlock).toMatch(/aria-label=["']搜索["']/);
    expect(headerBlock).toMatch(/aria-label=["']知识库["']/);
    expect(headerBlock).toMatch(/aria-label=["']每日摘要["']/);
    expect(headerBlock).toMatch(/aria-label=["']日记["']/);
  });

  it('places Settings at the far right after Search, Knowledge, and Daily Summary', () => {
    const headerBlock = TIDE.match(/<header[\s\S]*?<\/header>/)?.[0] || '';
    const searchIdx = headerBlock.indexOf('aria-label="搜索"');
    const knowledgeIdx = headerBlock.indexOf('aria-label="知识库"');
    const summaryIdx = headerBlock.indexOf('aria-label="每日摘要"');
    const settingsIdx = headerBlock.indexOf('aria-label="设置"');
    expect(searchIdx).toBeGreaterThan(-1);
    expect(knowledgeIdx).toBeGreaterThan(searchIdx);
    expect(summaryIdx).toBeGreaterThan(knowledgeIdx);
    expect(settingsIdx).toBeGreaterThan(summaryIdx);
    expect(headerBlock.trim()).toMatch(/<I\.Gear\s*\/><\/button>\s*<\/div>\s*<\/header>$/);
  });
});

describe('/summary uses I.Home instead of I.Wave', () => {
  it('top-left back link uses I.Home', () => {
    expect(SUMMARY).toMatch(/<a href=["']\/["'][^>]*>\s*[\s\S]*?<I\.Home\s*\/>/);
  });

  it('no I.Wave remaining in /summary (clean migration)', () => {
    expect(SUMMARY).not.toMatch(/<I\.Wave\s*\/>/);
  });

  it('back link still carries title="主页" and aria-label="主页"', () => {
    expect(SUMMARY).toMatch(/title=["']主页["']/);
    expect(SUMMARY).toMatch(/aria-label=["']主页["']/);
  });
});

describe('/portal uses house SVG instead of ← arrow', () => {
  it('the inline ← arrow text node is gone', () => {
    // The PR replaced `title="返回首页">←</a>` with an svg house. The ← must
    // no longer appear inside an anchor pointing to "/".
    expect(PORTAL).not.toMatch(/href=["']\/["'][^>]*>←</);
  });

  it('contains the canonical house SVG path', () => {
    expect(PORTAL).toContain(HOUSE_PATH);
  });

  it('the new home link carries title="主页" + aria-label', () => {
    expect(PORTAL).toMatch(/title=["']主页["']/);
    expect(PORTAL).toMatch(/aria-label=["']主页["']/);
  });

  it('portal stays free of cross-imports from components/lib.js (preserves the page-isolation stance)', () => {
    // The fix uses an inline <svg> rather than importing I.Home. Don't
    // add a `from "../../components/lib"` import in this PR.
    expect(PORTAL).not.toMatch(/from\s+['"]\.\.\/\.\.\/components\/lib/);
  });
});

describe('Knowledge page — its local I.Home definition is preserved (no regression)', () => {
  // 2026-07-04 PR9: the knowledge page was split into components. Its icon
  // set (still knowledge-scoped, NOT the shared components/lib.js) now lives
  // in components/knowledge/icons.jsx; the render site stays in page.js.
  it('knowledge module still defines its own Home icon locally (components/knowledge/icons.jsx)', () => {
    expect(KNOWLEDGE_ICONS).toMatch(/Home\s*:\s*\(\)\s*=>\s*<svg/);
  });

  it('Knowledge still renders an <I.Home /> in its header', () => {
    expect(KNOWLEDGE).toMatch(/<I\.Home\s*\/>/);
  });

  it('Knowledge\'s house icon uses the same canonical SVG path as lib.js (visual consistency)', () => {
    expect(KNOWLEDGE_ICONS).toContain(HOUSE_PATH);
  });
});

describe('Cross-page consistency — every home link points to "/"', () => {
  it('TideCalendar home anchor points to "/"', () => {
    expect(TIDE).toMatch(/<a href=["']\/["'][^>]*>\s*<I\.Home/);
  });

  it('/summary home anchor points to "/"', () => {
    expect(SUMMARY).toMatch(/<a href=["']\/["'][^>]*>\s*[\s\S]*?<I\.Home/);
  });

  it('/portal home anchor points to "/"', () => {
    expect(PORTAL).toMatch(/<a href=["']\/["'][^>]*>\s*<svg/);
  });

  it('/knowledge home anchor points to "/"', () => {
    expect(KNOWLEDGE).toMatch(/<a href=["']\/["']\s+style=\{S\.homeLink\}><I\.Home\s*\/><\/a>/);
  });
});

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
// 2026-07-12 Task 2 — shared header navigation component.
const APP_HEADER_NAV = read('components/AppHeaderNav.jsx');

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
  // 2026-07-12 Task 2 — the top-right link cluster moved into
  // components/AppHeaderNav.jsx. TideCalendar mounts the shared component
  // instead of the duplicated link cluster; header assertions read the
  // combined source so both files contribute to the searchable surface.
  const HEADER_SOURCE = (TIDE.match(/<header[\s\S]*?<\/header>/)?.[0] || '') + '\n' + APP_HEADER_NAV;

  it('NO more `isShellSurface ?` ternary wrapping module links', () => {
    // Match the OLD problem pattern: `isShellSurface ? ( ... <I.Sun ... ) : ( ... <I.Wave ... )`
    expect(TIDE).not.toMatch(/isShellSurface\s*\?\s*\(\s*<>\s*\n[\s\S]*?<I\.Sun/);
  });

  it('Today / Cal / Wave / Board / Radar module links are present in the header', () => {
    // 2026-07-12 Task 2 — /morning was replaced by /today (今日简报) as the
    // primary daily entry; /strategic-radar is now a persistent top-right entry.
    expect(HEADER_SOURCE).toMatch(/href=["']\/today["'][^>]*aria-label=["']今日简报["']/);
    expect(HEADER_SOURCE).toMatch(/href=["']\/calendar["'][^>]*aria-label=["']日程["']/);
    expect(HEADER_SOURCE).toMatch(/href=["']\/workspace["'][^>]*aria-label=["']工作台["']/);
    expect(HEADER_SOURCE).toMatch(/href=["']\/goal["'][^>]*aria-label=["']目标["']/);
    expect(HEADER_SOURCE).toMatch(/href=["']\/strategic-radar["'][^>]*aria-label=["']战略雷达["']/);
  });

  it('the I.Wave back-fallback link is gone (top-left house replaces it)', () => {
    expect(TIDE).not.toMatch(/<a href=["']\/["'][^>]*title=["']OSBORN PA Shell["']/);
  });

  it('every retained header shortcut carries aria-label for screen readers', () => {
    expect(HEADER_SOURCE).toMatch(/aria-label=["']日程["']/);
    expect(HEADER_SOURCE).toMatch(/aria-label=["']工作台["']/);
    // 2026-07-12 Task 2 — 晨间要事 removed; 今日简报 + 战略雷达 added.
    expect(HEADER_SOURCE).toMatch(/aria-label=["']今日简报["']/);
    expect(HEADER_SOURCE).toMatch(/aria-label=["']战略雷达["']/);
    expect(HEADER_SOURCE).toMatch(/aria-label=["']目标["']/);
    expect(HEADER_SOURCE).toMatch(/aria-label=["']轻重缓急["']/);
    expect(HEADER_SOURCE).toMatch(/aria-label=["']要事矩阵["']/);
    expect(HEADER_SOURCE).toMatch(/aria-label=["']设置["']/);
    expect(HEADER_SOURCE).toMatch(/aria-label=["']搜索["']/);
    expect(HEADER_SOURCE).toMatch(/aria-label=["']知识库["']/);
    expect(HEADER_SOURCE).toMatch(/aria-label=["']每日摘要["']/);
    expect(HEADER_SOURCE).toMatch(/aria-label=["']日记["']/);
  });

  it('places Settings at the far right after Search, Knowledge, and Daily Summary', () => {
    const searchIdx = APP_HEADER_NAV.indexOf('aria-label="搜索"');
    const knowledgeIdx = APP_HEADER_NAV.indexOf('aria-label="知识库"');
    const summaryIdx = APP_HEADER_NAV.indexOf('aria-label="每日摘要"');
    const settingsIdx = APP_HEADER_NAV.indexOf('aria-label="设置"');
    expect(searchIdx).toBeGreaterThan(-1);
    expect(knowledgeIdx).toBeGreaterThan(searchIdx);
    expect(summaryIdx).toBeGreaterThan(knowledgeIdx);
    expect(settingsIdx).toBeGreaterThan(summaryIdx);
    // Settings is the last icon rendered — the tail icon in AppHeaderNav is I.Gear.
    const iconRefs = APP_HEADER_NAV.match(/<I\.\w+/g) || [];
    expect(iconRefs[iconRefs.length - 1]).toBe('<I.Gear');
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

// 2026-07-12 Task 2 — Shared header navigation (docs plan §Task 2 + CTO amendment).
// Morning is retired as a header entry (route stays as a permanentRedirect to
// /today). Today (今日简报) and Strategic Radar (战略雷达) are the new
// persistent top-right entries; the duplicated top-right link cluster in
// TideCalendar.jsx is consolidated into a shared <AppHeaderNav /> component.
describe('Task 2 — Morning entry removed, Today + Strategic Radar added', () => {
  // Combined source: TideCalendar's <header> shell + AppHeaderNav's link cluster.
  const HEADER_SOURCE = (TIDE.match(/<header[\s\S]*?<\/header>/)?.[0] || '') + '\n' + APP_HEADER_NAV;

  it('the /morning anchor is deleted from the header (not merely hidden)', () => {
    expect(HEADER_SOURCE).not.toMatch(/href=["']\/morning["']/);
    expect(HEADER_SOURCE).not.toMatch(/aria-label=["']晨间要事["']/);
  });

  it('a /today anchor with aria-label="今日简报" is present in the header', () => {
    expect(HEADER_SOURCE).toMatch(/href=["']\/today["'][^>]*aria-label=["']今日简报["']/);
    expect(HEADER_SOURCE).toMatch(/href=["']\/today["'][^>]*title=["']今日简报["']/);
  });

  it('a /strategic-radar anchor with aria-label="战略雷达" is present in the header', () => {
    expect(HEADER_SOURCE).toMatch(/href=["']\/strategic-radar["'][^>]*aria-label=["']战略雷达["']/);
    expect(HEADER_SOURCE).toMatch(/href=["']\/strategic-radar["'][^>]*title=["']战略雷达["']/);
  });
});

describe('Task 2 — AppHeaderNav is the sole header nav owner', () => {
  it('TideCalendar mounts <AppHeaderNav /> instead of the duplicated link cluster', () => {
    expect(TIDE).toMatch(/<AppHeaderNav\b/);
    expect(TIDE).toMatch(/from ["']\.\/AppHeaderNav["']/);
  });

  it('AppHeaderNav.jsx accepts the ({ currentPath, onSearch, onSettings }) prop contract', () => {
    // Component name is exported (as function, forwardRef, or default) and
    // its props destructure lists currentPath, onSearch, onSettings.
    expect(APP_HEADER_NAV).toMatch(/\bAppHeaderNav\b/);
    expect(APP_HEADER_NAV).toMatch(/currentPath/);
    expect(APP_HEADER_NAV).toMatch(/onSearch/);
    expect(APP_HEADER_NAV).toMatch(/onSettings/);
    expect(APP_HEADER_NAV).toMatch(/export\s+(default\s+)?(function|const)\s+AppHeaderNav\b|export\s*\{[^}]*AppHeaderNav[^}]*\}|export\s+default\s+AppHeaderNav/);
  });

  it('AppHeaderNav renders native <a> anchors with aria-label + title for every entry it owns', () => {
    expect(APP_HEADER_NAV).toMatch(/href=["']\/today["'][^>]*aria-label=["']今日简报["']/);
    expect(APP_HEADER_NAV).toMatch(/href=["']\/strategic-radar["'][^>]*aria-label=["']战略雷达["']/);
    // Morning entry must not sneak in through the shared component either.
    expect(APP_HEADER_NAV).not.toMatch(/href=["']\/morning["']/);
    expect(APP_HEADER_NAV).not.toMatch(/aria-label=["']晨间要事["']/);
  });

  it('active-page state uses aria-current="page" plus a non-color visible indicator', () => {
    // WCAG 1.4.1 — "not by color alone". aria-current marks the active route
    // for AT; a non-color visual token (border / outline / underline / boxShadow)
    // makes it perceivable to sighted users regardless of hue.
    expect(APP_HEADER_NAV).toMatch(/aria-current=\{[\s\S]*?["']page["'][\s\S]*?\}/);
    expect(APP_HEADER_NAV).toMatch(/border|outline|boxShadow|textDecoration/);
  });

  it('exposes visible focus styles (does NOT strip the default focus outline)', () => {
    // If a focus rule appears, it must not zero the outline. Absence of any
    // focus rule is fine — the browser default is a visible outline.
    expect(APP_HEADER_NAV).not.toMatch(/outline\s*:\s*["']?\s*none\s*["']?/);
    expect(APP_HEADER_NAV).not.toMatch(/outline\s*:\s*0/);
  });
});

// 2026-07-12 Owner amendment (design doc §14) — Health Workspace (/today/health)
// is promoted to a FIRST-CLASS icon entry in the top-right header cluster,
// alongside Today (今日简报) and Strategic Radar (战略雷达). Today keeps
// surfacing health as an in-page module; this is an additional entry, not
// a reroute.
describe('Owner amendment — Health Workspace header entry', () => {
  const HEADER_SOURCE = (TIDE.match(/<header[\s\S]*?<\/header>/)?.[0] || '') + '\n' + APP_HEADER_NAV;

  it('adds I.Pulse (heartbeat/pulse line) icon to shared lib.js at 16×16 strokeWidth 2', () => {
    expect(LIB).toMatch(/Pulse\s*:\s*\(\)\s*=>\s*<svg/);
    const pulseBlock = LIB.match(/Pulse\s*:\s*\(\)\s*=>\s*<svg[^>]+>/)?.[0] || '';
    expect(pulseBlock).toMatch(/width="16"[\s\S]*height="16"[\s\S]*strokeWidth="2"/);
  });

  it('renders a /today/health anchor with aria-label + title "健康工作台"', () => {
    expect(APP_HEADER_NAV).toMatch(/href=["']\/today\/health["'][^>]*aria-label=["']健康工作台["']/);
    expect(APP_HEADER_NAV).toMatch(/href=["']\/today\/health["'][^>]*title=["']健康工作台["']/);
    expect(HEADER_SOURCE).toMatch(/href=["']\/today\/health["'][^>]*aria-label=["']健康工作台["']/);
  });

  it('uses <I.Pulse /> as the icon for the health entry', () => {
    const anchorBlock = APP_HEADER_NAV.match(/<a href=["']\/today\/health["'][^>]*>[\s\S]*?<\/a>/)?.[0] || '';
    expect(anchorBlock).toMatch(/<I\.Pulse\s*\/>/);
  });

  it('places the health entry immediately after /today and before /calendar', () => {
    const todayIdx = APP_HEADER_NAV.indexOf('href="/today"');
    const healthIdx = APP_HEADER_NAV.indexOf('href="/today/health"');
    const calendarIdx = APP_HEADER_NAV.indexOf('href="/calendar"');
    expect(todayIdx).toBeGreaterThan(-1);
    expect(healthIdx).toBeGreaterThan(todayIdx);
    expect(calendarIdx).toBeGreaterThan(healthIdx);
  });

  it('wires aria-current="page" and data-active for the health entry using the same pattern as siblings', () => {
    const anchorBlock = APP_HEADER_NAV.match(/<a href=["']\/today\/health["'][^>]*>/)?.[0] || '';
    expect(anchorBlock).toMatch(/aria-current=\{[^}]*["']page["'][^}]*\}/);
    expect(anchorBlock).toMatch(/data-active=\{[^}]*["']true["'][^}]*["']false["'][^}]*\}/);
  });

  it('marks /today/health active when currentPath starts with /today/health (query-string safe)', () => {
    // The active predicate must handle both bare "/today/health" and query
    // variants like "/today/health?section=protocols". A strict === would
    // silently drop the active indicator on tabbed sub-views.
    expect(APP_HEADER_NAV).toMatch(/["']\/today\/health["']/);
    expect(APP_HEADER_NAV).toMatch(/startsWith\(["']\/today\/health["']\)/);
  });

  it('does not disturb the /today entry (今日简报 stays a distinct exact-match anchor)', () => {
    // /today must remain its own anchor with exact-match active state — a
    // regex like /today.* would incorrectly light up on /today/health too.
    expect(APP_HEADER_NAV).toMatch(/href=["']\/today["'][^>]*aria-label=["']今日简报["']/);
    // The /today anchor's active predicate must be an equality check (not
    // a prefix / startsWith that would also match /today/health).
    const todayAnchor = APP_HEADER_NAV.match(/<a href=["']\/today["'][^>]*aria-current=[^>]*>/)?.[0] || '';
    expect(todayAnchor).not.toMatch(/startsWith\(["']\/today["']\)/);
  });
});

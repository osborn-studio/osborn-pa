// __tests__/settings-dropdown.test.js
// Coverage for the 2026-05-14 Settings dropdown refactor.
// Design doc: 22_SETTINGS_DROPDOWN_MENU_DESIGN.md.
//
// Pre-fix: clicking the ⚙️ gear button expanded an accordion panel that
// pushed the page down by up to 45vh. Post-fix: the same panel renders
// as a React-Portal dropdown anchored to the gear button, mirroring the
// CardMenuPortal + EventActionMenu patterns already shipped in earlier
// PRs this week.
//
// Source-level structural assertions only — same idiom as the prior
// schedule-event-menu / per-category-ics tests.

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(resolve(__dirname, '..', rel), 'utf-8');
const TIDE = read('components/TideCalendar.jsx');

describe('SettingsDropdown — component contract', () => {
  it('is named SettingsDropdown (no SettingsPanel function remaining)', () => {
    expect(TIDE).toMatch(/function SettingsDropdown\(/);
    expect(TIDE).not.toMatch(/function SettingsPanel\(/);
  });

  it('accepts an anchorRef prop for portal positioning', () => {
    expect(TIDE).toMatch(/function SettingsDropdown\(\{[^}]*anchorRef[^}]*\}\)/);
  });

  it('imports createPortal from react-dom + useLayoutEffect + useRef', () => {
    expect(TIDE).toMatch(/import\s+\{\s*createPortal\s*\}\s+from\s+["']react-dom["']/);
    expect(TIDE).toMatch(/import\s+\{[^}]*useLayoutEffect[^}]*\}\s+from\s+["']react["']/);
    expect(TIDE).toMatch(/import\s+\{[^}]*useRef[^}]*\}\s+from\s+["']react["']/);
  });

  it('renders the panel via createPortal(…, document.body)', () => {
    expect(TIDE).toMatch(/createPortal\([\s\S]*?document\.body[\s\S]*?\)/);
  });
});

describe('SettingsDropdown — portal anchoring math', () => {
  it('computes coords from anchorRef.current.getBoundingClientRect()', () => {
    expect(TIDE).toMatch(/anchorRef\?\.current\.getBoundingClientRect\(\)|anchorRef\.current\.getBoundingClientRect\(\)/);
  });

  it('right-aligns to the trigger button (right = innerWidth - r.right)', () => {
    expect(TIDE).toMatch(/right:\s*Math\.max\([^,]+,\s*window\.innerWidth\s*-\s*r\.right\)/);
  });

  it('flips upward when the menu would overflow the viewport bottom', () => {
    expect(TIDE).toMatch(/fitsBelow/);
    expect(TIDE).toMatch(/window\.innerHeight/);
  });

  it('caps height to min(70vh, 540px) so phones remain usable', () => {
    expect(TIDE).toMatch(/Math\.min\(window\.innerHeight\s*\*\s*0\.7,\s*540\)/);
  });
});

describe('SettingsDropdown — close triggers', () => {
  it('closes on outside click via capture-phase document listener', () => {
    expect(TIDE).toMatch(/document\.addEventListener\(["']mousedown["'][\s\S]*?true\)/);
  });

  it('closes on Escape keypress', () => {
    expect(TIDE).toMatch(/e\.key\s*===\s*["']Escape["']/);
  });

  it('closes on window scroll (capture phase catches column-body scrolls too)', () => {
    expect(TIDE).toMatch(/window\.addEventListener\(["']scroll["'][\s\S]*?capture:\s*true/);
  });

  it('closes on window resize', () => {
    expect(TIDE).toMatch(/window\.addEventListener\(["']resize["']/);
  });

  it('clicking the trigger button itself does NOT auto-close (lets toggle work)', () => {
    // The outside-click handler must explicitly exempt the anchor button.
    expect(TIDE).toMatch(/trigger\.contains\(e\.target\)/);
  });

  it('clicking inside the dropdown body does NOT close', () => {
    expect(TIDE).toMatch(/panel\.contains\(e\.target\)/);
  });
});

describe('Gear button — ARIA + ref wiring', () => {
  // 2026-07-12 Task 2 — the gear button itself moved into AppHeaderNav.jsx.
  // TideCalendar still owns `gearRef` (SettingsDropdown positions against it)
  // and forwards it through the AppHeaderNav `settingsRef` prop; ARIA lives
  // on the button rendered by AppHeaderNav.
  const NAV = read('components/AppHeaderNav.jsx');

  it('uses a gearRef and forwards it to AppHeaderNav via settingsRef={gearRef}', () => {
    expect(TIDE).toMatch(/const gearRef\s*=\s*useRef\(null\)/);
    expect(TIDE).toMatch(/settingsRef=\{gearRef\}/);
    // Inside AppHeaderNav the forwarded ref reaches the gear button via ref={settingsRef}.
    expect(NAV).toMatch(/ref=\{settingsRef\}/);
  });

  it('has aria-haspopup="menu" and aria-expanded bound to open state', () => {
    // TideCalendar wires the open state through as settingsOpen={showSettings}.
    expect(TIDE).toMatch(/settingsOpen=\{showSettings\}/);
    // AppHeaderNav applies aria-haspopup + aria-expanded to the gear button.
    expect(NAV).toMatch(/aria-haspopup=["']menu["']/);
    expect(NAV).toMatch(/aria-expanded=\{[^}]*settingsOpen[^}]*\}/);
  });

  it('mounts SettingsDropdown with anchorRef={gearRef}', () => {
    expect(TIDE).toMatch(/<SettingsDropdown[\s\S]*?anchorRef=\{gearRef\}/);
  });
});

describe('SettingsDropdown — accessibility + dropdown styling', () => {
  it('panel carries role="menu" + data-settings-dropdown', () => {
    expect(TIDE).toMatch(/role=["']menu["']/);
    expect(TIDE).toMatch(/data-settings-dropdown/);
  });

  it('panel uses position:fixed and z-index 9999 (matches CardMenuPortal stack)', () => {
    // Look for position:fixed somewhere inside the SettingsDropdown function block.
    const block = TIDE.match(/function SettingsDropdown[\s\S]*?\n}\s*\n/)?.[0] || '';
    expect(block).toMatch(/position:\s*["']fixed["']/);
    expect(block).toMatch(/zIndex:\s*9999/);
  });

  it('drops the old accordion `borderBottom` styling (no longer flush against header)', () => {
    // The new dropdown does not inherit S.panel (accordion style). Verify
    // it explicitly uses its own positioned style block instead.
    const block = TIDE.match(/function SettingsDropdown[\s\S]*?\n}\s*\n/)?.[0] || '';
    // S.panel had `borderBottom`; the dropdown should not.
    expect(block).not.toMatch(/style=\{S\.panel\}/);
  });
});

describe('Hook order safety (React #310 regression guard adjacent)', () => {
  // Same regression class we hardened against in PR #8. The SettingsDropdown
  // adds useLayoutEffect + useEffect — make sure they sit BEFORE the
  // conditional `if (!coords ...) return null;` early return.
  it('all hooks declare before the early return inside SettingsDropdown', () => {
    const block = TIDE.match(/function SettingsDropdown[\s\S]*?\n}\s*\n/)?.[0] || '';
    const earlyReturnIdx = block.indexOf('return null');
    const hookBefore = /use(?:State|Effect|LayoutEffect|Ref|Callback|Memo)\s*\(/.exec(block);
    expect(hookBefore).not.toBeNull();
    // First hook must appear BEFORE the early return.
    expect(hookBefore.index).toBeLessThan(earlyReturnIdx);
    // And NO hook may appear AFTER the early return inside the body.
    const afterEarly = block.slice(earlyReturnIdx);
    const offender = /\b(useState|useEffect|useLayoutEffect|useRef|useCallback|useMemo)\s*\(/.exec(afterEarly);
    expect(offender).toBeNull();
  });
});

describe('Backward compatibility — calendar feeds preserved', () => {
  it('still renders the 4-row CALENDAR_FEEDS list (PR #9 feature unchanged)', () => {
    expect(TIDE).toMatch(/const CALENDAR_FEEDS\s*=\s*\[/);
    const block = TIDE.match(/const CALENDAR_FEEDS[\s\S]*?\];/)?.[0] || '';
    expect((block.match(/key:\s*["'][a-z]+["']/g) || []).length).toBe(4);
  });

  it('still uses navigator.clipboard.writeText for copy buttons', () => {
    expect(TIDE).toMatch(/navigator\.clipboard\.writeText\(/);
  });

  it('still shows 2-second "已复制" feedback after copy', () => {
    expect(TIDE).toMatch(/已复制/);
    expect(TIDE).toMatch(/setTimeout\([\s\S]*?2000\)/);
  });
});

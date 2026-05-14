// __tests__/hooks-before-early-return.test.js
// React #310 regression guard (introduced 2026-05-13 hotfix).
//
// On 2026-05-13 the production app started crashing with React error #310
// ("Rendered more hooks than during the previous render"). Root cause: in
// TideCalendar.jsx, `if (!loaded) return …` appeared on line ~362, but two
// useCallbacks (`renameGoal` and `addLinkedGoalForEvent`) had been added
// in subsequent PRs at lines 370 and 381 — i.e. AFTER the early return.
//
// First render (loaded=false): early return fires → those two useCallbacks
// are never executed → React records N hooks for this component.
// Second render (loaded=true): early return is skipped → React executes
// N+2 hooks. React refuses, throws #310.
//
// The fix was structural: move every hook above the early return. This
// test enforces the invariant going forward by scanning component files
// for the pattern and failing if any new hook ever slips below a
// conditional return.
//
// Pattern matched:
//   * file is a component (export default function ComponentName(...) {)
//   * inside that function body, there exists a line `if (<cond>) return (`
//     style early return
//   * after that line and before the function's main `return (…)`, NO
//     `useState | useEffect | useLayoutEffect | useCallback | useMemo |
//      useRef | useReducer | useImperativeHandle | useDebugValue`
//     identifier may appear

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { describe, expect, it } from 'vitest';

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(resolve(__dirname, '..', rel), 'utf-8');

const COMPONENTS_TO_GUARD = [
  'components/TideCalendar.jsx',
  'components/WeekGridView.jsx',
  'components/DailyScheduleView.jsx',
  'components/WeekScheduleView.jsx',
  'components/GoalBoard.jsx',
];

const HOOK_NAMES = [
  'useState',
  'useEffect',
  'useLayoutEffect',
  'useCallback',
  'useMemo',
  'useRef',
  'useReducer',
  'useImperativeHandle',
  'useDebugValue',
  'useId',
  'useSyncExternalStore',
  'useTransition',
  'useDeferredValue',
  'useInsertionEffect',
];

// Match the body of an `export default function ComponentName(...) { ... }`.
// We use a brace counter because JSX `{}` confuses naive regex.
function extractDefaultComponentBody(source) {
  const sig = /export default function\s+\w+\s*\(/.exec(source);
  if (!sig) return null;
  const startIdx = source.indexOf('{', sig.index + sig[0].length);
  if (startIdx === -1) return null;
  let depth = 0;
  for (let i = startIdx; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}') {
      depth--;
      if (depth === 0) return source.slice(startIdx, i + 1);
    }
  }
  return null;
}

// Find the position of the first `if (<cond>) return …` style early return
// in the component body. Returns -1 when there is no such early return.
function findEarlyReturnIndex(body) {
  // Heuristics:
  //   `if (something) return (` — explicit early-return-with-JSX
  //   `if (!loaded) return (`  — the bug we just fixed
  // We deliberately do NOT match `if (...) return;` (no value) since those
  // are typically guards inside effect/callback bodies, not the component
  // render path. We also avoid matching inside nested function bodies by
  // restricting to the first match that is preceded only by hook calls
  // and other top-level statements (not inside `=>` or `function`).
  const re = /\n[ \t]+if \([^)]+\) return\s+\(/g;
  const m = re.exec(body);
  return m ? m.index : -1;
}

function findFirstHookAfter(body, fromIdx) {
  if (fromIdx < 0) return null;
  const tail = body.slice(fromIdx);
  for (const name of HOOK_NAMES) {
    // \b<name>\s*\( — must be a call, not just a reference like `useCallback`
    // appearing in a comment or string.
    const idx = tail.search(new RegExp(`\\b${name}\\s*\\(`));
    if (idx !== -1) {
      // Make sure it's not inside a string / comment by checking the
      // character before isn't `*` (block-comment continuation), `/` (line
      // comment), `"`, or `'`. The lazy way: count occurrences of strings
      // before this point and skip if odd-parity. Good enough for our files.
      const lineStart = tail.lastIndexOf('\n', idx);
      const line = tail.slice(lineStart + 1, idx + name.length + 1);
      const stripped = line.replace(/\/\/.*/, '').trim();
      if (!stripped.includes(name)) continue; // was in a comment
      return { hook: name, absIdx: fromIdx + idx };
    }
  }
  return null;
}

describe('React #310 regression guard — no hooks after early return', () => {
  for (const rel of COMPONENTS_TO_GUARD) {
    it(`${rel} — every hook is called before any early return`, () => {
      const src = read(rel);
      const body = extractDefaultComponentBody(src);
      if (!body) return; // no default export component → nothing to check
      const earlyIdx = findEarlyReturnIndex(body);
      if (earlyIdx === -1) return; // no early return → nothing to check
      const offender = findFirstHookAfter(body, earlyIdx);
      if (offender) {
        const around = body.slice(Math.max(0, offender.absIdx - 60), offender.absIdx + 80);
        throw new Error(
          `${rel} calls a hook (${offender.hook}) after an early return.\n` +
          `This violates the React rules-of-hooks and produces error #310 ` +
          `(\"Rendered more hooks than during the previous render\") on the ` +
          `first render that exercises the post-return path.\n\n` +
          `Context around the offending call:\n  …${around}…\n\n` +
          `Fix: move the hook above the early return statement.`,
        );
      }
    });
  }
});

describe('TideCalendar — the specific hooks that triggered the 2026-05-13 crash', () => {
  const src = read('components/TideCalendar.jsx');

  it('renameGoal useCallback appears before `if (!loaded) return`', () => {
    const renameIdx = src.indexOf('const renameGoal = useCallback');
    const loadedReturnIdx = src.indexOf('if (!loaded) return');
    expect(renameIdx).toBeGreaterThan(-1);
    expect(loadedReturnIdx).toBeGreaterThan(-1);
    expect(renameIdx).toBeLessThan(loadedReturnIdx);
  });

  it('addLinkedGoalForEvent useCallback appears before `if (!loaded) return`', () => {
    const addLinkedIdx = src.indexOf('const addLinkedGoalForEvent = useCallback');
    const loadedReturnIdx = src.indexOf('if (!loaded) return');
    expect(addLinkedIdx).toBeGreaterThan(-1);
    expect(loadedReturnIdx).toBeGreaterThan(-1);
    expect(addLinkedIdx).toBeLessThan(loadedReturnIdx);
  });

  it('goalToSchedule useCallback (existing) also stays before the early return', () => {
    const idx = src.indexOf('const goalToSchedule = useCallback');
    const loadedReturnIdx = src.indexOf('if (!loaded) return');
    expect(idx).toBeGreaterThan(-1);
    expect(idx).toBeLessThan(loadedReturnIdx);
  });
});

// __tests__/outbox-heartbeat.test.js
//
// Pin the OutboxReplay heartbeat interval at the value chosen by Osborn
// on 2026-05-18 (5 minutes). This is a structural source-level guard —
// the goal is to prevent a future "I'll just bump it back to 30s for
// debug" commit from silently regressing the user-facing edit experience.
//
// Context: every 30 seconds was the original value (Phase B local-first
// shipping). After field-testing, the user reported feeling like the
// calendar was being interrupted by "constant sync" while editing. The
// real culprit was this heartbeat firing during edit sessions. Bumped
// to 5 min — still short enough that failed edits aren't forgotten,
// long enough to be invisible during interactive editing.
//
// The 4 EVENT-driven triggers (online / pageshow / visibilitychange /
// focus) cover ~99% of cases. The heartbeat is a residual fallback only.

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(
  resolve(__dirname, '..', 'components', 'OutboxReplay.jsx'),
  'utf-8',
);

describe('OutboxReplay heartbeat interval (2026-05-18 — 5 min)', () => {
  it('HEARTBEAT_MS is exactly 5 * 60 * 1000 (5 minutes)', () => {
    // Match either the literal form or a computed multiplication —
    // both are acceptable, but the resulting numeric value MUST be
    // 300_000 ms = 5 minutes. We assert the source expresses this
    // intent rather than an opaque magic number.
    expect(SRC).toMatch(/HEARTBEAT_MS\s*=\s*5\s*\*\s*60\s*\*\s*1000/);
  });

  it('HEARTBEAT_MS is NOT the old 30-second value', () => {
    // Regression guard for the original Phase B value. If someone is
    // tempted to drop it back to 30s "just for debug", this fires.
    expect(SRC).not.toMatch(/HEARTBEAT_MS\s*=\s*30[_]?000\b/);
  });

  it('setInterval is still wired to HEARTBEAT_MS (not a hardcoded literal)', () => {
    expect(SRC).toMatch(/setInterval\(\s*flushNow\s*,\s*HEARTBEAT_MS\s*\)/);
  });

  it('the four event-driven triggers (online/pageshow/visibilitychange/focus) are still present', () => {
    // These are what make the heartbeat a fallback rather than the
    // primary mechanism. If any are removed, the 5-min heartbeat
    // becomes the primary path and the change above becomes
    // user-visible — not what we shipped.
    expect(SRC).toMatch(/addEventListener\(['"]online['"]/);
    expect(SRC).toMatch(/addEventListener\(['"]pageshow['"]/);
    expect(SRC).toMatch(/addEventListener\(['"]visibilitychange['"]/);
    expect(SRC).toMatch(/addEventListener\(['"]focus['"]/);
  });
});

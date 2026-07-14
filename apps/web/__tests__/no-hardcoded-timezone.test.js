// __tests__/no-hardcoded-timezone.test.js
// Blueprint v2 PR6 enforcement — 时间规范（全库强制）: date-boundary logic
// must go through lib/i18n/timezone.js, never inline
// `toLocaleDateString(..., { timeZone: "Asia/Shanghai" })` or fixed
// `+08:00` anchors. This structural test fails the build on regressions.

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const WEB_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");

// Directories that hold shippable source (tests and generated deps excluded).
const SCAN_DIRS = ["app", "components", "lib", "scripts"];

// The only files allowed to spell out the default zone or an example of
// the forbidden pattern.
const ALLOWLIST = new Set([
  "lib/i18n/timezone.js", // DEFAULT_TIMEZONE definition + doc comment
  "components/lib.js", // TIMEZONES selector option list (values, not logic)
]);

const FORBIDDEN = [
  /timeZone:\s*["']Asia\/Shanghai["']/, // inline Intl usage
  /TZID=Asia\/Shanghai/, // ICS literals
  /T00:00:00\+08:00/, // fixed-offset midnight anchors
  /timezone:\s*["']Asia\/Shanghai["']/, // stamping rows with a literal zone
];

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".next" || name === "generated") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(js|mjs|jsx)$/.test(name)) out.push(p);
  }
  return out;
}

describe("no hardcoded Asia/Shanghai outside lib/i18n", () => {
  it("finds zero forbidden timezone patterns in source", () => {
    const offenders = [];
    for (const dir of SCAN_DIRS) {
      for (const file of walk(join(WEB_ROOT, dir))) {
        const rel = relative(WEB_ROOT, file);
        if (ALLOWLIST.has(rel)) continue;
        const src = readFileSync(file, "utf-8");
        for (const re of FORBIDDEN) {
          if (re.test(src)) offenders.push(`${rel} ← ${re}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});

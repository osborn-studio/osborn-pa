// __tests__/today-workspace-routes.test.js
// Task 1 source-contract: /workspace is the canonical home; /morning
// permanently redirects to /today; /workspace shell renders TideCalendar
// with surface="workspace". See CTO Amendment #2 in
// docs/superpowers/plans/2026-07-12-today-life-horizon-strategic-radar.md.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p) => readFileSync(join(process.cwd(), p), "utf8");

describe("canonical routes", () => {
  it("root redirects to /workspace", () => {
    expect(read("app/page.js")).toMatch(/redirect\(["']\/workspace["']\)/);
  });

  it("/morning is a permanent redirect to /today", () => {
    expect(read("app/morning/page.js")).toMatch(/permanentRedirect\(["']\/today["']\)/);
  });

  it("/workspace passes surface=\"workspace\" to TideCalendar", () => {
    expect(read("app/workspace/page.js")).toMatch(/surface=["']workspace["']/);
  });
});

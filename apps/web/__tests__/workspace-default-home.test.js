// __tests__/workspace-default-home.test.js
// 2026-07-05 owner 决策：默认首屏是工作台（/workspace）。默认进入 /today
// 显得突兀且不便日常使用，故 `/` 重定向回 /workspace（TideCalendar shell）。
// 旧 `/?view=…` 深链必须原样转发 — 迁移兼容契约不变。

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p) => readFileSync(join(process.cwd(), p), "utf8");

describe("/ → workspace redirect", () => {
  const src = read("app/page.js");
  it("redirects the bare root to /workspace (the workbench)", () => {
    expect(src).toMatch(/redirect\(['"]\/workspace['"]\)/);
    expect(src).not.toMatch(/redirect\(['"]\/today['"]\)/);
  });
  it("forwards legacy ?view= deep links to /workspace", () => {
    expect(src).toMatch(/redirect\(`\/workspace\?view=\$\{view\}`\)/);
    for (const v of ["schedule", "workspace", "board", "priority", "matrix", "diary", "gantt"]) {
      expect(src).toContain(`'${v}'`);
    }
  });
});

describe("/workspace shell", () => {
  it("renders the TideCalendar shell", () => {
    const src = read("app/workspace/page.js");
    expect(src).toMatch(/<TideCalendar \/>/);
  });
  it("header module links point at /workspace, not /", () => {
    const tide = read("components/TideCalendar.jsx");
    expect(tide).toMatch(/href="\/workspace\?view=priority"/);
    expect(tide).toMatch(/href="\/workspace\?view=matrix"/);
    expect(tide).toMatch(/href="\/workspace\?view=diary"/);
    expect(tide).not.toMatch(/href="\/\?view=/);
  });
});

describe("PWA start_url", () => {
  it("launches installed apps into the workbench, matching the web root default", () => {
    const manifest = JSON.parse(read("public/manifest.json"));
    expect(manifest.start_url).toBe("/workspace");
  });
});

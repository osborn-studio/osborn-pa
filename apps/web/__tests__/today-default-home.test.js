// __tests__/today-default-home.test.js
// 2026-07-12 Fable 5 CTO Amendment #2 反转 2026-07-04 决策：`/` 直接
// 重定向到 /workspace（TideCalendar shell 回归默认首屏）；旧
// `/?view=…` 深链必须原样转发到 /workspace — 兼容契约照旧。

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p) => readFileSync(join(process.cwd(), p), "utf8");

describe("/ → Workspace redirect", () => {
  const src = read("app/page.js");
  it("redirects the bare root to /workspace", () => {
    expect(src).toMatch(/redirect\(['"]\/workspace['"]\)/);
    expect(src).not.toMatch(/<TideCalendar/);
  });
  it("forwards legacy ?view= deep links to /workspace", () => {
    expect(src).toMatch(/redirect\(`\/workspace\?view=\$\{view\}`\)/);
    // 每个历史 view 值都在白名单里（含 gantt 旧别名）。
    for (const v of ["schedule", "workspace", "board", "priority", "matrix", "diary", "gantt"]) {
      expect(src).toContain(`'${v}'`);
    }
  });
});

describe("/workspace shell", () => {
  it("renders the TideCalendar shell", () => {
    const src = read("app/workspace/page.js");
    expect(src).toMatch(/<TideCalendar surface="workspace" \/>/);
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
  it("launches installed apps straight into Today", () => {
    const manifest = JSON.parse(read("public/manifest.json"));
    expect(manifest.start_url).toBe("/today");
  });
});

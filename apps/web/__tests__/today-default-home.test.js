// __tests__/today-default-home.test.js
// 2026-07-04 owner 决策：Today 是默认首屏（blueprint v2 §7 原则③④）。
// `/` 重定向到 /today；TideCalendar shell 迁至 /workspace；旧
// `/?view=…` 深链必须原样转发 — 这是本次迁移的兼容契约。

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p) => readFileSync(join(process.cwd(), p), "utf8");

describe("/ → Today redirect", () => {
  const src = read("app/page.js");
  it("redirects the bare root to /today", () => {
    expect(src).toMatch(/redirect\(['"]\/today['"]\)/);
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
  it("launches installed apps straight into Today", () => {
    const manifest = JSON.parse(read("public/manifest.json"));
    expect(manifest.start_url).toBe("/today");
  });
});

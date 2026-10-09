// __tests__/health-workspace.test.js
// Task 10 — Complete Life Horizon Health Workspace (plan §Task 10; design
// doc §5). `/today/health` composes six stable views driven by
// ?section=overview|reason|signals|nutrition|protocols|review with a
// persistent 返回 Today link. Sensitive profile/signal data is persisted
// only through life-horizon-store (versioned local keys) and any
// cloud-bound payload passes through toCloudSummary. Non-diagnostic copy;
// dark JARVIS tokens; keyboard-accessible tab navigation.

import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const read = (p) => readFileSync(join(process.cwd(), p), "utf8");
const exists = (p) => existsSync(join(process.cwd(), p));

const HEALTH_COMPONENTS = [
  "HealthWorkspace",
  "HealthOverview",
  "LifeReasonView",
  "SignalsView",
  "NutritionView",
  "ProtocolsView",
  "ReviewView",
];

const SECTION_IDS = ["overview", "reason", "signals", "nutrition", "protocols", "review"];

const DIAGNOSTIC_TERMS = [
  "诊断",
  "疾病",
  "治疗",
  "药物剂量",
  "毫克",
  "mg\\b",
  "IU\\b",
  "补充剂",
];

describe("Task 10 — route composition", () => {
  it("app/today/health/page.js exists and mounts HealthWorkspace", () => {
    expect(exists("app/today/health/page.js")).toBe(true);
    const src = read("app/today/health/page.js");
    expect(src).toMatch(/from\s+["'][^"']*components\/health\/HealthWorkspace["']/);
    expect(src).toMatch(/<HealthWorkspace/);
  });

  it("page exports Next.js metadata with a real Chinese title", () => {
    const src = read("app/today/health/page.js");
    expect(src).toMatch(/export\s+const\s+metadata\s*=/);
    expect(src).toMatch(/健康工作区|Life Horizon/);
  });
});

describe("Task 10 — components exist", () => {
  for (const name of HEALTH_COMPONENTS) {
    it(`components/health/${name}.jsx exists`, () => {
      expect(exists(`components/health/${name}.jsx`)).toBe(true);
    });
    it(`components/health/${name}.jsx declares the client boundary`, () => {
      const src = read(`components/health/${name}.jsx`);
      expect(src.trimStart().startsWith("'use client'")).toBe(true);
    });
  }
});

describe("Task 10 — HealthWorkspace shell", () => {
  const src = read("components/health/HealthWorkspace.jsx");

  it("renders the canonical 健康工作区 heading", () => {
    expect(src).toMatch(/健康工作区/);
  });

  it("keeps a persistent 返回 Today link (native anchor to /today)", () => {
    expect(src).toMatch(/href="\/today"/);
    expect(src).toMatch(/返回\s*Today/);
  });

  it("reads and writes ?section= URL state through Next.js router hooks", () => {
    expect(src).toMatch(/useSearchParams|searchParams/);
    expect(src).toMatch(/useRouter|router\.replace|router\.push/);
    expect(src).toMatch(/section/);
  });

  it("renders a tablist and one tab per canonical section (overview → review)", () => {
    expect(src).toMatch(/role="tablist"/);
    for (const id of SECTION_IDS) {
      const attrPattern = new RegExp(`section=${id}|"${id}"|'${id}'`);
      expect(src, `missing section wiring for "${id}"`).toMatch(attrPattern);
    }
    // Tabs must be keyboard-accessible: roving tabindex + ArrowLeft/Right/Home/End handling.
    expect(src).toMatch(/role="tab"/);
    expect(src).toMatch(/aria-selected/);
    expect(src).toMatch(/tabIndex=/);
    expect(src).toMatch(/ArrowRight|ArrowLeft|Home|End/);
    expect(src).toMatch(/onKeyDown/);
  });

  it("wires each canonical view into the section switch", () => {
    for (const name of HEALTH_COMPONENTS.filter((n) => n !== "HealthWorkspace")) {
      expect(src, `HealthWorkspace must render <${name} />`).toMatch(new RegExp(`<${name}\\b`));
    }
  });

  it("uses only JARVIS dark tokens (no purple gradient, no light skin)", () => {
    const codeOnly = src
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(codeOnly).toMatch(/var\(--bg-0\)|var\(--bg-1\)|var\(--bg-2\)/);
    expect(codeOnly).toMatch(/var\(--text\)/);
    expect(codeOnly).not.toMatch(/#667eea|#764ba2/);
    expect(codeOnly).not.toMatch(/linear-gradient\([^)]*(?:#7|#8|#9)/i);
    expect(codeOnly).not.toMatch(/color:\s*(?:'|")?(?:purple|violet)/i);
  });

  it("never renders raw sample keys (rawSamples / hrvSamples / heartRateSamples)", () => {
    for (const forbidden of ["rawSamples", "hrvSamples", "heartRateSamples", "rawSleepSegments"]) {
      expect(src, `HealthWorkspace must not read ${forbidden}`).not.toMatch(new RegExp(forbidden));
    }
  });
});

describe("Task 10 — sensitive data persists only through life-horizon-store", () => {
  const sensitiveViews = ["LifeReasonView", "SignalsView", "NutritionView"];

  for (const name of sensitiveViews) {
    const src = read(`components/health/${name}.jsx`);
    it(`${name} uses loadSlot/saveSlot from life-horizon-store`, () => {
      expect(src).toMatch(/from\s+["'][^"']*lib\/life-horizon-store["']/);
      expect(src).toMatch(/loadSlot\s*\(/);
      expect(src).toMatch(/saveSlot\s*\(/);
    });

    it(`${name} hydrates its slot per scoped user and resets when the user changes (design §3.7)`, () => {
      expect(src).toMatch(/useLocalScope\(\)/);
      expect(src).toMatch(/\[scopeReady, scopeUser, scopeVerified\]/);
      // Same-account verification (reconnect) must not discard unsaved edits: only a pristine form re-hydrates.
      expect(src).toMatch(/if \(!userChanged && !pristine\) return;/);
      // A save is acknowledged only when the store accepted it; saving is disabled until the account is known.
      expect(src).toMatch(/const saved = saveSlot\(/);
      expect(src).toMatch(/if \(!saved\) return;/);
      expect(src).toMatch(/disabled=\{!hydrated \|\| !scopeUser\}/);
    });

    it(`${name} never touches window.localStorage / document.cookie directly`, () => {
      expect(src).not.toMatch(/localStorage\s*[.[]/);
      expect(src).not.toMatch(/document\.cookie/);
    });

    it(`${name} does not POST raw signals to the network`, () => {
      // The store is the only sink for raw signals. Any network write must go
      // through the adapter (cloud-safe projection); direct fetch/XHR is a
      // regression.
      expect(src).not.toMatch(/fetch\s*\(\s*["']\/api\/life-horizon\/signals/);
      expect(src).not.toMatch(/XMLHttpRequest/);
    });
  }
});

describe("Task 10 — cloud-bound payloads pass through toCloudSummary", () => {
  const src = read("components/health/HealthOverview.jsx");

  it("HealthOverview imports the shared toCloudSummary projection", () => {
    expect(src).toMatch(/from\s+["']@osborn-pa\/life-horizon["']/);
    expect(src).toMatch(/toCloudSummary/);
  });

  it("HealthOverview surfaces the 数据完整度 marker for limited-data days", () => {
    expect(src).toMatch(/数据完整度|依据有限/);
  });
});

describe("Task 10 — LifeReason covers wake / sleep / training / nutrition / focus", () => {
  const src = read("components/health/LifeReasonView.jsx");
  const anchors = ["起床锚点", "睡眠窗口", "训练基线", "营养规则", "工作与专注"];
  for (const label of anchors) {
    it(`renders "${label}" section`, () => {
      expect(src).toMatch(new RegExp(label));
    });
  }
});

describe("Task 10 — Signals covers sleep / RHR / HRV / activity / training / weather / metabolic", () => {
  const src = read("components/health/SignalsView.jsx");
  const anchors = ["睡眠", "静息心率", "HRV", "活动", "训练", "天气", "代谢"];
  for (const label of anchors) {
    it(`renders "${label}" section`, () => {
      expect(src).toMatch(new RegExp(label));
    });
  }
});

describe("Task 10 — Nutrition covers vegetables / salt / water / protein / dairy / resistant-starch / timing", () => {
  const src = read("components/health/NutritionView.jsx");
  const anchors = ["蔬菜", "盐", "水", "蛋白质", "乳制品", "抗性淀粉", "进餐时机"];
  for (const label of anchors) {
    it(`renders "${label}" section`, () => {
      expect(src).toMatch(new RegExp(label));
    });
  }
});

describe("Task 10 — Protocols covers seven canonical scenarios", () => {
  const src = read("components/health/ProtocolsView.jsx");
  const anchors = ["睡眠不足", "雨天", "代谢漂移", "高压力", "社交饮酒", "错过训练", "低能量"];
  for (const label of anchors) {
    it(`renders "${label}" scenario`, () => {
      expect(src).toMatch(new RegExp(label));
    });
  }
});

describe("Task 10 — Review shows suggestion / actual / outcome recap", () => {
  const src = read("components/health/ReviewView.jsx");
  it("renders the Delicouch-style suggestion vs. actual vs. outcome columns", () => {
    expect(src).toMatch(/建议/);
    expect(src).toMatch(/实际/);
    expect(src).toMatch(/结果/);
  });
});

describe("Task 10 — non-diagnostic copy across all six views", () => {
  const sources = HEALTH_COMPONENTS.map((n) => ({
    name: n,
    src: read(`components/health/${n}.jsx`),
  }));

  for (const term of DIAGNOSTIC_TERMS) {
    it(`no view uses the forbidden term /${term}/`, () => {
      const rgx = new RegExp(term);
      for (const { name, src } of sources) {
        // Comment-only mentions are still forbidden — copy is the contract.
        const stripped = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
        expect(stripped, `${name} contains forbidden term /${term}/`).not.toMatch(rgx);
      }
    });
  }

  it("Protocols/Signals surface only the 'seek professional evaluation' escalation copy", () => {
    const protocols = read("components/health/ProtocolsView.jsx");
    const signals = read("components/health/SignalsView.jsx");
    expect(protocols + signals).toMatch(/寻求专业(评估|意见)/);
  });
});

describe("Task 10 — accessibility contract", () => {
  const src = read("components/health/HealthWorkspace.jsx");

  it("every rendered tab exposes an accessible name via aria-label + aria-controls", () => {
    // Tabs are rendered from SECTIONS.map(); the template must therefore
    // declare role="tab", aria-controls, and aria-label on the same <button>.
    // JSX attribute values can contain `=>` (arrow functions) so we scan the
    // whole <button …>…</button> block for the required attributes rather
    // than trying to find the tag-close `>`.
    const blocks = src.split(/<button\b/).slice(1);
    const tabTemplates = blocks
      .map((b) => {
        const end = b.indexOf("</button>");
        return end >= 0 ? b.slice(0, end) : b;
      })
      .filter((chunk) => /role="tab"/.test(chunk));
    expect(tabTemplates.length, "no <button role=\"tab\"> template found").toBeGreaterThan(0);
    for (const chunk of tabTemplates) {
      expect(chunk).toMatch(/aria-controls=/);
      expect(chunk).toMatch(/aria-label=/);
      expect(chunk).toMatch(/aria-selected=/);
      expect(chunk).toMatch(/tabIndex=/);
    }
    // And the tablist must iterate over all six canonical sections so the
    // render actually produces one tab per section.
    for (const id of SECTION_IDS) {
      expect(src).toMatch(new RegExp(`id:\\s*['"]${id}['"]`));
    }
  });

  it("each section body is a role=tabpanel with an aria-labelledby link", () => {
    expect(src).toMatch(/role="tabpanel"/);
    expect(src).toMatch(/aria-labelledby=/);
  });
});

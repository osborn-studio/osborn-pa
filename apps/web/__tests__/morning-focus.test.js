import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("../components/MorningView.jsx", import.meta.url), "utf8");
const route = readFileSync(new URL("../app/api/life/priorities/route.js", import.meta.url), "utf8");

describe("Morning Focus integration", () => {
  it("uses the shared resolver and hides the focus surface when empty", () => {
    expect(source).toContain("resolveMorningPriorities(goals)");
    expect(source).toContain("priorities.length > 0");
    expect(source).toContain("data-morning-focus");
    expect(source).not.toContain("今日目标全部完成");
  });

  it("exposes the same resolver through a grant-gated user API (P0-b2: life_completion)", () => {
    expect(route).toContain('authenticatedUser(request, { feature: "life_completion" })');
    expect(route).toContain("scopeReads: true");
    expect(route).toContain("resolveMorningPriorities(goals)");
  });
});

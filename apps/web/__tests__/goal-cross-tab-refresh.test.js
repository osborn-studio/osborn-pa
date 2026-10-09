import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const SRC = fs.readFileSync(path.join(process.cwd(), "components/TideCalendar.jsx"), "utf8");

describe("Goal board cross-tab refresh", () => {
  it("keeps request headers stable so refresh effects do not reattach every render", () => {
    expect(SRC).toMatch(/useMemo/);
    expect(SRC).toMatch(/const notionHeaders = useMemo\(\(\) => \(\{ "Content-Type": "application\/json" \}\), \[\]\)/);
  });

  it("refreshes goals when a stale workspace tab is focused or made visible", () => {
    expect(SRC).toMatch(/document\.addEventListener\("visibilitychange", onVisible\)/);
    expect(SRC).toMatch(/window\.addEventListener\("focus", scheduleRefresh\)/);
    expect(SRC).toMatch(/fetchNotionGoals\(true\)/);
  });

  it("applies fresh localStorage snapshots from another workspace tab before cloud refresh", () => {
    expect(SRC).toMatch(/window\.addEventListener\("storage", onStorage\)/);
    // The cache key is per signed-in user (design §3.7): only this account's key triggers a refresh.
    expect(SRC).toMatch(/event\.key !== storageKey\(CACHE_KEY, uid\)/);
    expect(SRC).toMatch(/applyFreshCache\(\)/);
    expect(SRC).toMatch(/splitGoals\(cached\)/);
  });
});

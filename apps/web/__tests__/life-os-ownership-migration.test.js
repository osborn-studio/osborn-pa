import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const appSql = readFileSync(new URL("../scripts/migrations/0025-life-os-ownership.sql", import.meta.url), "utf8");
const supabaseSql = readFileSync(new URL("../../../supabase/migrations/20260802100000_life_os_ownership.sql", import.meta.url), "utf8");

describe("Life OS ownership migration", () => {
  it("keeps the operational and Supabase migrations identical", () => {
    expect(appSql).toBe(supabaseSql);
  });

  it.each(["tasks", "goal_event_links", "goal_task_links"])("owner-scopes %s", (table) => {
    expect(appSql).toContain(`alter table public.${table}`);
    expect(appSql).toMatch(new RegExp(`public\\.${table} enable row level security`));
  });

  it("fails closed when legacy rows cannot be assigned an owner", () => {
    expect(appSql).toContain("ownership backfill blocked");
    expect(appSql).toContain("alter column user_id set not null");
  });
});

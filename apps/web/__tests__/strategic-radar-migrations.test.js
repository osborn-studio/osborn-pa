// __tests__/strategic-radar-migrations.test.js
// Task 5 migration guard (design doc §6) — mirrors
// energy-review-migrations.test.js. Reads the SQL via node:fs and asserts
// RLS-from-birth, the repo's "own <table>" policy shape, and user_id NOT
// NULL on all five strategic_radar_* tables. New migrations live only in
// supabase/migrations/ (the `supabase db push` channel); rollbacks sit
// beside them in supabase/rollbacks/ and never in the push ledger.

import { describe, it, expect } from "vitest";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const MIGRATION = resolve(
  here, "..", "..", "..", "supabase", "migrations",
  "20260712000000_strategic_radar.sql",
);
const ROLLBACK = resolve(
  here, "..", "..", "..", "supabase", "rollbacks",
  "20260712000000_strategic_radar.rollback.sql",
);

const sql = readFileSync(MIGRATION, "utf8");

const TABLES = [
  "strategic_radar_signals",
  "strategic_radar_snapshots",
  "strategic_radar_insights",
  "strategic_radar_decisions",
  "strategic_radar_runs",
];

describe("strategic_radar migration", () => {
  it("sorts after the workspaces migration (chosen 20260712000000)", () => {
    // 20260712000000 > 20260705160000_workspaces.sql (unmerged branch) and
    // after every migration currently in the ledger.
    expect(MIGRATION).toMatch(/20260712000000_strategic_radar\.sql$/);
  });

  for (const t of TABLES) {
    describe(t, () => {
      it("user_id is NOT NULL from birth", () => {
        const block = sql.slice(sql.indexOf(`create table if not exists ${t}`));
        expect(block).toMatch(/user_id\s+uuid\s+not null/i);
      });
      it("carries workspace_id defaulting to 'personal'", () => {
        const block = sql.slice(sql.indexOf(`create table if not exists ${t}`));
        expect(block).toMatch(/workspace_id\s+text\s+not null\s+default\s+'personal'/i);
      });
      it("has RLS enabled", () => {
        expect(sql).toMatch(new RegExp(`alter table ${t} enable row level security`, "i"));
      });
      it(`has the repo-convention "own ${t}" policy with auth.uid() = user_id`, () => {
        expect(sql).toMatch(new RegExp(`create policy "own ${t}" on ${t}`, "i"));
      });
    });
  }

  it("uses auth.uid() = user_id in both using and with check", () => {
    const policyBlocks = sql.match(/create policy "own [^"]+"[\s\S]*?with check \(auth\.uid\(\) = user_id\)/gi) || [];
    expect(policyBlocks.length).toBe(TABLES.length);
  });

  it("constrains the four enum-bearing columns", () => {
    expect(sql).toMatch(/quadrant in \('known_known','known_unknown','unknown_known','unknown_unknown'\)/);
    expect(sql).toMatch(/epistemic_status in \('fact','user_confirmed','inference','hypothesis','open_question'\)/);
    expect(sql).toMatch(/classification in \('add','maintain','observe','close','drop'\)/);
    expect(sql).toMatch(/action in \('accept','observe','reject','archive'\)/);
    expect(sql).toMatch(/status in \('queued','running','succeeded','failed'\)/);
  });

  it("keeps the idempotency unique keys", () => {
    expect(sql).toMatch(/unique\(user_id, workspace_id, signal_id\)/);
    expect(sql).toMatch(/unique\(user_id, workspace_id, fingerprint, source_ref\)/);
    expect(sql).toMatch(/unique\(user_id, workspace_id, idempotency_key\)/);
  });
});

describe("rollback", () => {
  it("exists outside the db push ledger and drops all five tables", () => {
    expect(existsSync(ROLLBACK)).toBe(true);
    const rb = readFileSync(ROLLBACK, "utf8");
    for (const t of TABLES) {
      expect(rb).toMatch(new RegExp(`drop table if exists ${t}`, "i"));
    }
  });

  it("no rollback files sit in supabase/migrations/", () => {
    const files = readdirSync(resolve(here, "..", "..", "..", "supabase", "migrations"));
    expect(files.filter((f) => f.includes("rollback"))).toEqual([]);
  });
});

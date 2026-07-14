// __tests__/strategic-radar-corpus-migrations.test.js
// Migration guard for the baseline corpus layer (requirement §11). Mirrors
// strategic-radar-migrations.test.js: asserts RLS-from-birth, the repo's
// "own <table>" policy shape, user_id NOT NULL, workspace_id default, the
// enum checks, and the idempotency unique keys. New migrations live only in
// supabase/migrations/; the rollback sits in supabase/rollbacks/.

import { describe, it, expect } from "vitest";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const MIGRATION = resolve(
  here, "..", "..", "..", "supabase", "migrations",
  "20260714000000_strategic_radar_corpus.sql",
);
const ROLLBACK = resolve(
  here, "..", "..", "..", "supabase", "rollbacks",
  "20260714000000_strategic_radar_corpus.rollback.sql",
);

const sql = readFileSync(MIGRATION, "utf8");

const TABLES = [
  "strategic_radar_corpus_documents",
  "strategic_radar_corpus_links",
];

describe("strategic_radar_corpus migration", () => {
  it("sorts after every existing migration (chosen 20260714000000)", () => {
    const migDir = resolve(here, "..", "..", "..", "supabase", "migrations");
    const files = readdirSync(migDir).filter((f) => f.endsWith(".sql"));
    const mine = "20260714000000_strategic_radar_corpus.sql";
    for (const f of files) {
      if (f === mine) continue;
      expect(mine > f).toBe(true);
    }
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

  it("uses auth.uid() = user_id in both using and with check for every table", () => {
    const policyBlocks = sql.match(/create policy "own [^"]+"[\s\S]*?with check \(auth\.uid\(\) = user_id\)/gi) || [];
    expect(policyBlocks.length).toBe(TABLES.length);
  });

  it("constrains the doc_type and ref_type enums", () => {
    expect(sql).toMatch(/doc_type in \('baseline','overview','correction','strategy-doc'\)/);
    expect(sql).toMatch(/ref_type in \('signal','insight'\)/);
  });

  it("keeps the corpus idempotency unique keys and the manifest index", () => {
    expect(sql).toMatch(/unique\(user_id, workspace_id, content_hash\)/);
    expect(sql).toMatch(/unique\(user_id, workspace_id, corpus_id\)/);
    expect(sql).toMatch(/unique\(user_id, workspace_id, corpus_id, ref_type, ref_id, section_anchor\)/);
    expect(sql).toMatch(/on strategic_radar_corpus_documents\(user_id, workspace_id, doc_type, effective_at desc\)/);
  });
});

describe("rollback", () => {
  it("exists outside the db push ledger and drops both corpus tables", () => {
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

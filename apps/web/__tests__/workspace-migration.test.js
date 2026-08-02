// __tests__/workspace-migration.test.js — structural guards for the M4
// workspace migration: the additive/non-breaking contract and the RLS shape.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SQL = readFileSync(resolve(__dirname, "..", "scripts/migrations/0024-workspaces.sql"), "utf-8");

describe("migration 0024 workspaces", () => {
  it("creates workspace + workspace_member with role", () => {
    expect(SQL).toMatch(/create table if not exists workspace \(/);
    expect(SQL).toMatch(/create table if not exists workspace_member \(/);
    expect(SQL).toMatch(/role\s+text\s+not null default 'reader'/);
    expect(SQL).toMatch(/check \(kind in \('personal', 'org'\)\)/);
    expect(SQL).toMatch(/check \(role in \('reader', 'writer', 'admin'\)\)/);
  });

  it("enforces one personal workspace per user", () => {
    expect(SQL).toMatch(/create unique index if not exists uq_workspace_personal_owner on workspace\(owner_id\) where kind = 'personal'/);
  });

  it("adds workspace_id to content_item + grain as NULLABLE (additive, no backfill)", () => {
    // The added columns FK with ON DELETE SET NULL and carry no NOT NULL — so
    // existing rows survive without a backfill.
    expect(SQL).toMatch(/alter table content_item add column if not exists workspace_id uuid references workspace\(id\) on delete set null/);
    expect(SQL).toMatch(/alter table grain\s+add column if not exists workspace_id uuid references workspace\(id\) on delete set null/);
    expect(SQL).not.toMatch(/add column if not exists workspace_id uuid[^;]*not null/);
  });

  it("uses SECURITY DEFINER membership helpers to avoid RLS recursion", () => {
    expect(SQL).toMatch(/create or replace function public\.my_workspace_ids\(\)[\s\S]*?security definer/);
    expect(SQL).toMatch(/create or replace function public\.my_writable_workspace_ids\(\)[\s\S]*?role in \('writer', 'admin'\)/);
    expect(SQL).toMatch(/security definer set search_path = ''/);
    expect(SQL).toMatch(/from public\.workspace_member/);
  });

  it("adds workspace-scoped read + role-gated write policies (permissive, OR-ed)", () => {
    expect(SQL).toMatch(/create policy "workspace read content_item" on content_item for select/);
    expect(SQL).toMatch(/create policy "workspace write content_item" on content_item for update[\s\S]*?my_writable_workspace_ids/);
    expect(SQL).toMatch(/create policy "workspace read grain" on grain for select/);
    expect(SQL).toMatch(/create policy "workspace write grain" on grain for update[\s\S]*?my_writable_workspace_ids/);
  });
});

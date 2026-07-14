// __tests__/energy-review-migrations.test.js
// Phase 2 data layer guard (blueprint v2 §6) — the energy_entries and
// reviews migration must keep RLS-from-birth and the owning policies.
// Same text-level pattern as multi-tenant-migrations.test.js; note the
// file lives in supabase/migrations/ (the `supabase db push` channel —
// the single home for new migrations as of 2026-07-04).

import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const MIGRATION = resolve(
  here, '..', '..', '..', 'supabase', 'migrations',
  '20260704090000_energy_review_tables.sql',
);
const ROLLBACK = resolve(
  here, '..', '..', '..', 'supabase', 'rollbacks',
  '20260704090000_energy_review_tables.rollback.sql',
);

const sql = readFileSync(MIGRATION, 'utf8');

describe('energy_entries table', () => {
  it('user_id NOT NULL with cascade from birth', () => {
    expect(sql).toMatch(/user_id\s+uuid\s+not null references auth\.users\(id\) on delete cascade/i);
  });
  it('RLS enabled + owning policy', () => {
    expect(sql).toMatch(/alter table energy_entries enable row level security/i);
    expect(sql).toMatch(/create policy "own energy_entries" on energy_entries/i);
  });
  it('kind is constrained to energy|mood|focus and value to 0–10', () => {
    expect(sql).toMatch(/kind in \('energy', 'mood', 'focus'\)/);
    expect(sql).toMatch(/value between 0 and 10/);
  });
  it('upsert key (user_id, date, slot, kind)', () => {
    expect(sql).toMatch(/unique \(user_id, date, slot, kind\)/);
  });
});

describe('reviews table', () => {
  it('user_id NOT NULL with cascade from birth', () => {
    // Two tables in one file — assert the reviews block specifically.
    const reviewsBlock = sql.slice(sql.indexOf('create table if not exists reviews'));
    expect(reviewsBlock).toMatch(/user_id\s+uuid\s+not null references auth\.users\(id\) on delete cascade/i);
  });
  it('RLS enabled + owning policy', () => {
    expect(sql).toMatch(/alter table reviews enable row level security/i);
    expect(sql).toMatch(/create policy "own reviews" on reviews/i);
  });
  it('period constrained to day|week with one review per period', () => {
    expect(sql).toMatch(/period in \('day', 'week'\)/);
    expect(sql).toMatch(/unique \(user_id, period, period_start\)/);
  });
});

describe('rollback', () => {
  it('exists outside the db push ledger and drops both tables', () => {
    expect(existsSync(ROLLBACK)).toBe(true);
    const rb = readFileSync(ROLLBACK, 'utf8');
    expect(rb).toMatch(/drop table if exists energy_entries/i);
    expect(rb).toMatch(/drop table if exists reviews/i);
  });
  it('no rollback files sit in supabase/migrations/', () => {
    // db push executes every .sql in that dir — a rollback there would
    // drop production tables on the next push.
    const { readdirSync } = require('node:fs');
    const files = readdirSync(resolve(here, '..', '..', '..', 'supabase', 'migrations'));
    expect(files.filter((f) => f.includes('rollback'))).toEqual([]);
  });
});

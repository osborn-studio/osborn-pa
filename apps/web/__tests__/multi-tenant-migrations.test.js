// __tests__/multi-tenant-migrations.test.js
// PR5 guard — the multi-tenant migration files must keep asserting RLS
// and per-table owning policies. This is a text-level regression test:
// nothing runs against Postgres, but a well-meaning edit that removes
// `enable row level security` or drops the "own …" policy fails here.
//
// Covers migrations 0011, 0013, 0014, 0015. Migration 0012 (app_state)
// intentionally ships RLS-off (the flip lands in 0013), so it is not
// checked for RLS here.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const M = (name) =>
  readFileSync(resolve(here, '..', 'scripts', 'migrations', name), 'utf8');

function expectsRlsAndPolicy(sql, table) {
  expect(sql).toMatch(new RegExp(`alter\\s+table\\s+${table}\\s+enable\\s+row\\s+level\\s+security`, 'i'));
  expect(sql).toMatch(new RegExp(`create\\s+policy\\s+"own\\s+${table.replace(/_/g, '[_ ]')}"?\\s+on\\s+${table}`, 'i'));
}

describe('0011-multi-tenant.sql', () => {
  const sql = M('0011-multi-tenant.sql');
  it('enables RLS on goals + policy "own goals"', () => {
    expect(sql).toMatch(/alter table goals\s+enable row level security/i);
    expect(sql).toMatch(/create policy "own goals"\s+on goals/i);
  });
  it('enables RLS on calendar_events + policy "own events"', () => {
    expect(sql).toMatch(/alter table calendar_events\s+enable row level security/i);
    expect(sql).toMatch(/create policy "own events"\s+on calendar_events/i);
  });
  it('enables RLS on saved_urls + policy "own knowledge"', () => {
    expect(sql).toMatch(/alter table saved_urls\s+enable row level security/i);
    expect(sql).toMatch(/create policy "own knowledge"\s+on saved_urls/i);
  });
});

describe('0013-multi-tenant-flip.sql', () => {
  const sql = M('0013-multi-tenant-flip.sql');
  it('has an orphan guard that raises on missing user_id', () => {
    expect(sql).toMatch(/raise exception .*orphan rows without user_id/i);
  });
  it('enables RLS on all four tables', () => {
    for (const t of ['goals', 'calendar_events', 'saved_urls', 'app_state']) {
      expect(sql).toMatch(new RegExp(`alter table ${t}\\s+enable row level security`, 'i'));
    }
  });
  it('creates "own app_state" policy', () => {
    expect(sql).toMatch(/create policy "own app_state" on app_state/i);
  });
});

describe('0014-articles-queue-user-id.sql', () => {
  const sql = M('0014-articles-queue-user-id.sql');
  it('adds user_id, backfills, enforces NOT NULL', () => {
    expect(sql).toMatch(/add column if not exists user_id uuid/i);
    expect(sql).toMatch(/update articles_queue set user_id = :owner_id where user_id is null/i);
    expect(sql).toMatch(/alter column user_id set not null/i);
  });
  it('enables RLS + policy', () => {
    expectsRlsAndPolicy(sql, 'articles_queue');
  });
});

describe('0015-multi-tenant-tables.sql', () => {
  const sql = M('0015-multi-tenant-tables.sql');
  for (const t of ['user_settings', 'api_tokens', 'channel_identities']) {
    it(`${t}: RLS on + "own ${t}" policy`, () => {
      expectsRlsAndPolicy(sql, t);
    });
  }
  it('audit_log: RLS on + split select/insert policies (no update/delete)', () => {
    expect(sql).toMatch(/alter table audit_log\s+enable row level security/i);
    expect(sql).toMatch(/create policy "read own audit_log"\s+on audit_log for select/i);
    expect(sql).toMatch(/create policy "insert own audit_log"\s+on audit_log for insert/i);
    expect(sql).not.toMatch(/create policy .*on audit_log for update/i);
    expect(sql).not.toMatch(/create policy .*on audit_log for delete/i);
  });
  it('api_tokens stores only the token hash, never the raw token', () => {
    expect(sql).toMatch(/token_hash\s+text\s+not null/i);
    expect(sql).not.toMatch(/token\s+text\s+not null/i);
  });
});

describe('0016-articles-queue-drop-owner-default.sql', () => {
  const sql = M('0016-articles-queue-drop-owner-default.sql');
  it('drops the owner default from articles_queue.user_id', () => {
    expect(sql).toMatch(/alter table articles_queue\s+alter column user_id drop default/i);
  });
  it('does not accidentally drop the column or disable RLS', () => {
    expect(sql).not.toMatch(/drop column .*user_id/i);
    expect(sql).not.toMatch(/disable row level security/i);
  });
});

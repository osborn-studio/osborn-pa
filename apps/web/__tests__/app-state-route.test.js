// __tests__/app-state-route.test.js
// Structural guards for the cloud-backed app_state route + the two
// components that were migrated off localStorage-only storage.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(resolve(__dirname, '..', rel), 'utf-8');

describe('/api/app-state route', () => {
  const SRC = read('app/api/app-state/route.js');

  it('allowlists only the known keys (not an arbitrary blob store)', () => {
    expect(SRC).toMatch(/ALLOWED_KEYS\s*=\s*new Set\(\[\s*["']project-priority-v2["'],\s*["']milestones["']\s*\]\)/);
    expect(SRC).toMatch(/ALLOWED_KEYS\.has\(k\)/);
  });

  it('requires integration/inbox bearer auth on GET and PUT', () => {
    expect(SRC).toMatch(/export async function GET[\s\S]*?if \(!integrationBearerAuth\(request\)\) return withCors\(unauthorized\(\)\)/);
    expect(SRC).toMatch(/export async function PUT[\s\S]*?if \(!integrationBearerAuth\(request\)\) return withCors\(unauthorized\(\)\)/);
  });

  it('scopes every read/write by the resolved user_id', () => {
    expect(SRC).toMatch(/resolveUserIdOrOwner\(request\)/);
    expect(SRC).toMatch(/\.eq\(["']user_id["'],\s*userId\)/);
    expect(SRC).toMatch(/user_id:\s*userId/);
  });

  it('upserts on (user_id, key) conflict', () => {
    expect(SRC).toMatch(/\.upsert\([\s\S]*?onConflict:\s*["']user_id,key["']/);
  });
});

describe('migration 0012 creates app_state', () => {
  const SQL = read('scripts/migrations/0012-app-state.sql');
  it('creates the table with (user_id, key) PK + jsonb value', () => {
    expect(SQL).toMatch(/create table if not exists app_state/);
    expect(SQL).toMatch(/primary key \(user_id, key\)/);
    expect(SQL).toMatch(/value\s+jsonb/);
  });
});

describe('components migrated to cloud-backed sync', () => {
  it('ProjectPriorityMatrix uses loadSyncedList/saveSyncedList for items', () => {
    const SRC = read('components/ProjectPriorityMatrix.jsx');
    expect(SRC).toMatch(/import \{ loadSyncedList, saveSyncedList \} from "\.\.\/lib\/app-state-sync"/);
    expect(SRC).toMatch(/loadSyncedList\(PROJECT_PRIORITY_CLOUD_KEY, PROJECT_PRIORITY_STORAGE_KEY\)/);
    expect(SRC).toMatch(/saveSyncedList\(PROJECT_PRIORITY_CLOUD_KEY, PROJECT_PRIORITY_STORAGE_KEY, items\)/);
    // guarded against PUT-on-hydration
    expect(SRC).toMatch(/if \(!hydratedRef\.current\) return/);
  });

  it('MilestoneView uses cloud-backed load/save', () => {
    const SRC = read('components/MilestoneView.jsx');
    expect(SRC).toMatch(/import \{ loadSyncedList, saveSyncedList \} from "\.\.\/lib\/app-state-sync"/);
    expect(SRC).toMatch(/loadSyncedList\(MILESTONES_CLOUD_KEY, STORAGE_KEY\)/);
    expect(SRC).toMatch(/saveSyncedList\(MILESTONES_CLOUD_KEY, STORAGE_KEY, list\)/);
  });
});

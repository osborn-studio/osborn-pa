// __tests__/dedicated-knowledge-vault.test.js
// Coverage for the 2026-05-16 dedicated Knowledge vault topology
// (design doc 29_DEDICATED_KNOWLEDGE_VAULT_DESIGN.md).
//
// Three slices:
//   1. stripKnowledgeFolderPrefix() — pure helper
//   2. buildKnowledgeNote(row, {vault:'dedicated'}) path policy
//   3. sync-queue.mjs + knowledge-vault-backfill.mjs structural guards
//      that prove the KNOWLEDGE_VAULT_PATH env routing actually wires up

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';

import {
  buildKnowledgeNote,
  stripKnowledgeFolderPrefix,
} from '../lib/local/materializers.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(resolve(__dirname, '..', rel), 'utf-8');

// ── 1. stripKnowledgeFolderPrefix ─────────────────────────────────────────

describe('stripKnowledgeFolderPrefix — folder-prefix normaliser', () => {
  it('strips the 05-knowledge/ prefix from the top of a path', () => {
    expect(stripKnowledgeFolderPrefix('05-knowledge/foo.md')).toBe('foo.md');
  });

  it('strips only the top-level prefix; nested 05-knowledge stays', () => {
    expect(stripKnowledgeFolderPrefix('05-knowledge/2026/foo.md')).toBe('2026/foo.md');
    expect(stripKnowledgeFolderPrefix('05-knowledge/notes/05-knowledge.md')).toBe('notes/05-knowledge.md');
  });

  it('leaves non-prefixed paths untouched', () => {
    expect(stripKnowledgeFolderPrefix('foo.md')).toBe('foo.md');
    expect(stripKnowledgeFolderPrefix('02-goals/x.md')).toBe('02-goals/x.md');
    expect(stripKnowledgeFolderPrefix('a/b/c.md')).toBe('a/b/c.md');
  });

  it('null / undefined / empty input → pass-through (no crash)', () => {
    expect(stripKnowledgeFolderPrefix(null)).toBeNull();
    expect(stripKnowledgeFolderPrefix(undefined)).toBeUndefined();
    expect(stripKnowledgeFolderPrefix('')).toBe('');
  });

  it('non-string input returns as-is (defensive)', () => {
    expect(stripKnowledgeFolderPrefix(42)).toBe(42);
  });
});

// ── 2. buildKnowledgeNote — vault mode ────────────────────────────────────

describe('buildKnowledgeNote — vault mode', () => {
  const baseRow = {
    id: '11111111-2222-3333-4444-555555555555',
    title: 'Hello World',
    summary: 'sum',
    content: 'body',
    tags: ['x'],
    obsidian_path: '05-knowledge/hello-world-11111111.md',
    created_at: '2026-05-16T08:00:00.000Z',
    read_at: null,
  };

  it('default (no opts) = shared mode — backward-compatible', () => {
    const a = buildKnowledgeNote(baseRow);
    const b = buildKnowledgeNote(baseRow, { vault: 'shared' });
    expect(a.canonical_path).toBe('05-knowledge/hello-world-11111111.md');
    expect(b.canonical_path).toBe('05-knowledge/hello-world-11111111.md');
    expect(a.canonical_path).toBe(b.canonical_path);
  });

  it('dedicated mode strips the 05-knowledge/ prefix from obsidian_path', () => {
    const note = buildKnowledgeNote(baseRow, { vault: 'dedicated' });
    expect(note.canonical_path).toBe('hello-world-11111111.md');
  });

  it('dedicated mode preserves subfolders below the prefix', () => {
    const row = { ...baseRow, obsidian_path: '05-knowledge/2026/Q2/foo-abc12345.md' };
    const note = buildKnowledgeNote(row, { vault: 'dedicated' });
    expect(note.canonical_path).toBe('2026/Q2/foo-abc12345.md');
  });

  it('dedicated mode fallback (null obsidian_path) drops prefix entirely', () => {
    const row = { ...baseRow, obsidian_path: null };
    const note = buildKnowledgeNote(row, { vault: 'dedicated' });
    expect(note.canonical_path).toMatch(/^Hello-World-11111111\.md$/);
    expect(note.canonical_path).not.toContain('05-knowledge/');
  });

  it('shared mode fallback keeps the prefix (legacy unchanged)', () => {
    const row = { ...baseRow, obsidian_path: null };
    const note = buildKnowledgeNote(row, { vault: 'shared' });
    expect(note.canonical_path).toMatch(/^05-knowledge\/Hello-World-11111111\.md$/);
  });

  it('invalid vault value falls back to shared (no crash, no silent prefix loss)', () => {
    const note = buildKnowledgeNote(baseRow, { vault: 'bogus' });
    expect(note.canonical_path).toBe('05-knowledge/hello-world-11111111.md');
  });

  it('content body is unchanged regardless of vault mode (same frontmatter, same markdown)', () => {
    const shared = buildKnowledgeNote(baseRow, { vault: 'shared' });
    const dedicated = buildKnowledgeNote(baseRow, { vault: 'dedicated' });
    // The canonical_path appears INSIDE the frontmatter, so the two bodies
    // differ in that one field — but the markdown body itself (title +
    // summary + content section) is identical.
    expect(shared.content).toMatch(/^# Hello World/m);
    expect(dedicated.content).toMatch(/^# Hello World/m);
    expect(shared.content).toMatch(/## 原文内容\s+body/);
    expect(dedicated.content).toMatch(/## 原文内容\s+body/);
    // canonical_path field reflects the mode:
    expect(shared.content).toMatch(/canonical_path: 05-knowledge\/hello-world-11111111\.md/);
    expect(dedicated.content).toMatch(/canonical_path: hello-world-11111111\.md/);
  });
});

// ── 3. sync-queue.mjs routing ─────────────────────────────────────────────

describe('sync-queue.mjs — KNOWLEDGE_VAULT_PATH routing', () => {
  const SRC = read('scripts/sync-queue.mjs');

  it('getContext() reads KNOWLEDGE_VAULT_PATH and exposes it as KNOWLEDGE_VAULT', () => {
    expect(SRC).toMatch(/KNOWLEDGE_VAULT\s*=\s*process\.env\.KNOWLEDGE_VAULT_PATH/);
    expect(SRC).toMatch(/_ctx\s*=\s*\{[\s\S]*?KNOWLEDGE_VAULT[\s\S]*?\}/);
  });

  it('materializeKnowledge() chooses targetVault = KNOWLEDGE_VAULT || VAULT', () => {
    const block = SRC.match(/async function materializeKnowledge[\s\S]*?\n\}/)?.[0] || '';
    expect(block).toMatch(/const targetVault\s*=\s*KNOWLEDGE_VAULT\s*\|\|\s*VAULT/);
  });

  it('materializeKnowledge() picks vaultMode = "dedicated" when KNOWLEDGE_VAULT set, else "shared"', () => {
    const block = SRC.match(/async function materializeKnowledge[\s\S]*?\n\}/)?.[0] || '';
    expect(block).toMatch(/vaultMode\s*=\s*KNOWLEDGE_VAULT\s*\?\s*["']dedicated["']\s*:\s*["']shared["']/);
  });

  it('materializeKnowledge() passes vaultMode to buildKnowledgeNote', () => {
    const block = SRC.match(/async function materializeKnowledge[\s\S]*?\n\}/)?.[0] || '';
    expect(block).toMatch(/buildKnowledgeNote\(row,\s*\{\s*vault:\s*vaultMode\s*\}\)/);
  });

  it('writeNoteIdempotent() now accepts { vaultOverride } and respects it for path-escape guard', () => {
    expect(SRC).toMatch(/async function writeNoteIdempotent\([^)]*,\s*\{\s*vaultOverride\s*\}/);
    const block = SRC.match(/async function writeNoteIdempotent[\s\S]*?\n\}/)?.[0] || '';
    expect(block).toMatch(/vaultRoot\s*=\s*vaultOverride\s*\|\|\s*ctx\.VAULT/);
    expect(block).toMatch(/filePath\.startsWith\(vaultRoot\)/);
  });

  it('materializeKnowledge() routes writes through writeNoteIdempotent with vaultOverride: targetVault', () => {
    const block = SRC.match(/async function materializeKnowledge[\s\S]*?\n\}/)?.[0] || '';
    expect(block).toMatch(/writeNoteIdempotent\(note,\s*\{\s*vaultOverride:\s*targetVault\s*\}\)/);
  });

  it('manifest read + write both use targetVault (not the shared VAULT)', () => {
    const block = SRC.match(/async function materializeKnowledge[\s\S]*?\n\}/)?.[0] || '';
    expect(block).toMatch(/loadManifest\(targetVault\)/);
    expect(block).toMatch(/saveManifest\(targetVault,\s*manifest\)/);
  });

  it('logs which mode + vault is in use so cron logs make routing obvious', () => {
    const block = SRC.match(/async function materializeKnowledge[\s\S]*?\n\}/)?.[0] || '';
    expect(block).toMatch(/vault=\$\{vaultMode\}/);
    expect(block).toMatch(/\$\{targetVault\}/);
  });

  it('legacy paths still work — goals/schedule materializers never receive vaultOverride', () => {
    const goalBlock = SRC.match(/async function materializeGoals[\s\S]*?\n\}/)?.[0] || '';
    const scheduleBlock = SRC.match(/async function materializeSchedule[\s\S]*?\n\}/)?.[0] || '';
    expect(goalBlock).not.toMatch(/vaultOverride/);
    expect(scheduleBlock).not.toMatch(/vaultOverride/);
  });
});

// ── 4. backfill script routing ────────────────────────────────────────────

describe('knowledge-vault-backfill.mjs — KNOWLEDGE_VAULT_PATH routing', () => {
  const SRC = read('scripts/knowledge-vault-backfill.mjs');

  it('header documents the new env var + dedicated mode', () => {
    expect(SRC).toMatch(/KNOWLEDGE_VAULT_PATH/);
    expect(SRC).toMatch(/dedicated/);
  });

  it('getContext() resolves vault with the documented precedence chain', () => {
    expect(SRC).toMatch(/const explicit\s*=\s*flags\.vault\s*\|\|\s*null/);
    expect(SRC).toMatch(/const dedicatedEnv\s*=\s*process\.env\.KNOWLEDGE_VAULT_PATH\s*\|\|\s*null/);
    expect(SRC).toMatch(/const sharedEnv\s*=\s*process\.env\.OBSIDIAN_VAULT_PATH\s*\|\|\s*null/);
  });

  it('vaultMode is "dedicated" when explicit OR KNOWLEDGE_VAULT_PATH set, "shared" otherwise', () => {
    expect(SRC).toMatch(/vaultMode\s*=\s*\(explicit\s*\|\|\s*dedicatedEnv\)\s*\?\s*['"]dedicated['"]\s*:\s*['"]shared['"]/);
  });

  it('context returns vaultMode so downstream code can pass it through', () => {
    expect(SRC).toMatch(/return\s*\{[\s\S]*?vaultMode[\s\S]*?\}/);
  });

  it('processRow passes vaultMode into buildKnowledgeNote', () => {
    expect(SRC).toMatch(/buildKnowledgeNote\(row,\s*\{\s*vault:\s*ctx\.vaultMode\s*\}\)/);
  });

  it('stdout summary surfaces the mode so the operator knows which vault was written', () => {
    expect(SRC).toMatch(/mode\s*:\s*\$\{ctx\.vaultMode\}/);
  });
});

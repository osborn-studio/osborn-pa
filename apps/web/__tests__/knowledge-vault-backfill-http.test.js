// __tests__/knowledge-vault-backfill-http.test.js
// Structural guards for the 2026-05-17 HTTP-mode knowledge vault
// backfill script (design doc 32).
//
// The script is operator-grade and runs against the live HTTP API of
// osbornpa.com, so we don't unit-test the network path here. Instead we
// guard the architectural invariants that make the script substitutable
// for the original Supabase-direct script:
//   - Uses the shared buildKnowledgeNote() materializer
//   - Forces dedicated-vault mode (matches design doc 29 path policy)
//   - Requires --vault and INBOX_TOKEN (script exits, not silently misroutes)
//   - Has explicit collision-dedupe + hash-based idempotency
//   - Companion plist/wrapper templates are in ops/ and reference each other

import { describe, expect, it } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(resolve(__dirname, '..', rel), 'utf-8');
const exists = (rel) => existsSync(resolve(__dirname, '..', '..', '..', rel));

const SCRIPT = read('scripts/knowledge-vault-backfill-http.mjs');

describe('knowledge-vault-backfill-http.mjs — architectural guards', () => {
  it('imports buildKnowledgeNote from the shared materializer (single source of truth)', () => {
    expect(SCRIPT).toMatch(
      /import\s*\{\s*buildKnowledgeNote\s*\}\s*from\s*['"]\.\.\/lib\/local\/materializers\.js['"]/,
    );
  });

  it('forces dedicated-vault mode (per design doc 29 + 32, never falls back to shared)', () => {
    expect(SCRIPT).toMatch(/buildKnowledgeNote\(row,\s*\{\s*vault:\s*['"]dedicated['"]\s*\}\)/);
  });

  it('exits with code 2 when --vault is missing (no silent misroute to $HOME)', () => {
    expect(SCRIPT).toMatch(/--vault=<dir>\s+is required/);
    // The exit follows the FATAL log line.
    const block = SCRIPT.match(/if \(!flags\.vault\)[\s\S]{0,200}process\.exit\(2\);?/);
    expect(block).toBeTruthy();
  });

  it('requires INBOX_TOKEN from .env.local (the same secret the browser button uses)', () => {
    expect(SCRIPT).toMatch(/process\.env\.INBOX_TOKEN/);
    expect(SCRIPT).toMatch(/INBOX_TOKEN missing/);
  });

  it('uses APP_URL as the base (default), and accepts --app-url override', () => {
    expect(SCRIPT).toMatch(/process\.env\.APP_URL/);
    expect(SCRIPT).toMatch(/--app-url=/);
  });

  it('paginates the list endpoint with limit=50 (matches server clamp)', () => {
    expect(SCRIPT).toMatch(/PAGE_SIZE\s*=\s*50/);
    expect(SCRIPT).toMatch(/\/api\/knowledge-list\?page=/);
  });

  it('fetches each article body via /api/knowledge-content?id=', () => {
    expect(SCRIPT).toMatch(/\/api\/knowledge-content\?id=/);
  });

  it('sends Bearer auth on every outbound request', () => {
    expect(SCRIPT).toMatch(/Authorization:\s*`Bearer\s*\$\{TOKEN\}`/);
  });

  it('has hash-based idempotency skip (same content → no rewrite)', () => {
    expect(SCRIPT).toMatch(/hashContent\(/);
    expect(SCRIPT).toMatch(/createHash\(['"]sha256['"]\)/);
  });

  it('has in-flight collision dedupe (appends -<8-char shortid> to canonical path)', () => {
    expect(SCRIPT).toMatch(/seenPaths\.has\(canonical\)/);
    expect(SCRIPT).toMatch(/id\.slice\(0,\s*8\)/);
  });

  it('summary reports cloud / processed / written / skipped / collisions / errors', () => {
    for (const label of ['cloud', 'processed', 'written', 'skipped', 'collisions', 'errors']) {
      expect(SCRIPT).toMatch(new RegExp(label));
    }
  });
});

describe('Mac mini cron ops templates — must exist and cross-reference', () => {
  it('wrapper script template exists at ops/bin/', () => {
    expect(exists('ops/bin/osborn-knowledge-vault-sync.sh')).toBe(true);
  });

  it('launchd plist template exists at ops/launchd/', () => {
    expect(exists('ops/launchd/com.osborn.knowledge-vault-sync.plist')).toBe(true);
  });

  it('plist points at the wrapper script path operators install to', () => {
    const plist = readFileSync(
      resolve(__dirname, '..', '..', '..', 'ops/launchd/com.osborn.knowledge-vault-sync.plist'),
      'utf-8',
    );
    expect(plist).toMatch(/\/Users\/osborn\/bin\/osborn-knowledge-vault-sync\.sh/);
  });

  // 2026-05-18 — schedule switched from StartInterval=300 (every 5 min)
  // to StartCalendarInterval Hour=2 Minute=0 (daily 2am). Per user
  // preference: Obsidian Sync handles device fanout once the file lands,
  // sub-day latency isn't worth the 288 polls/day.
  it('plist runs daily at 02:00 via StartCalendarInterval (not 5-min polling)', () => {
    const plist = readFileSync(
      resolve(__dirname, '..', '..', '..', 'ops/launchd/com.osborn.knowledge-vault-sync.plist'),
      'utf-8',
    );
    expect(plist).toMatch(/<key>StartCalendarInterval<\/key>/);
    expect(plist).toMatch(/<key>Hour<\/key>\s*<integer>2<\/integer>/);
    expect(plist).toMatch(/<key>Minute<\/key>\s*<integer>0<\/integer>/);
    // Must NOT have a competing StartInterval key (would double-fire).
    expect(plist).not.toMatch(/<key>StartInterval<\/key>/);
    // Must NOT have RunAtLoad=true — we don't want a sync every time
    // launchctl reloads the plist or the user logs in. Operators use
    // `launchctl kickstart -k` for explicit one-off runs.
    expect(plist).not.toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
  });

  it('wrapper soft-fails (exit 0) when the external vault is unmounted (no launchd backoff)', () => {
    const wrapper = readFileSync(
      resolve(__dirname, '..', '..', '..', 'ops/bin/osborn-knowledge-vault-sync.sh'),
      'utf-8',
    );
    expect(wrapper).toMatch(/if \[ ! -d "\$VAULT" \]/);
    expect(wrapper).toMatch(/vault not mounted/);
    // The unmounted branch must `exit 0` — otherwise launchd enters
    // exponential backoff and floods the log.
    const block = wrapper.match(/if \[ ! -d "\$VAULT" \][\s\S]{0,200}exit 0/);
    expect(block).toBeTruthy();
  });

  it('wrapper invokes the HTTP backfill script with --quiet (cron-friendly output)', () => {
    const wrapper = readFileSync(
      resolve(__dirname, '..', '..', '..', 'ops/bin/osborn-knowledge-vault-sync.sh'),
      'utf-8',
    );
    expect(wrapper).toMatch(/scripts\/knowledge-vault-backfill-http\.mjs/);
    expect(wrapper).toMatch(/--quiet/);
    expect(wrapper).toMatch(/--vault=/);
  });

  it('wrapper rotates its own log when it exceeds 5 MB (5242880 bytes)', () => {
    const wrapper = readFileSync(
      resolve(__dirname, '..', '..', '..', 'ops/bin/osborn-knowledge-vault-sync.sh'),
      'utf-8',
    );
    expect(wrapper).toMatch(/5242880/);
  });
});

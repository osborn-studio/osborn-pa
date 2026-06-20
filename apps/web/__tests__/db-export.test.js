// __tests__/db-export.test.js
// Structural guards for the daily Supabase JSON backup (db-export.mjs)
// and its Mac mini cron templates. The script hits the live Supabase REST
// API, so we assert architecture, not the network path.

import { describe, expect, it } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(resolve(__dirname, '..', rel), 'utf-8');
const repoFile = (rel) => readFileSync(resolve(__dirname, '..', '..', '..', rel), 'utf-8');
const repoExists = (rel) => existsSync(resolve(__dirname, '..', '..', '..', rel));

const SCRIPT = read('scripts/db-export.mjs');

describe('db-export.mjs — architecture', () => {
  it('backs up the three canonical tables by default', () => {
    expect(SCRIPT).toMatch(/DEFAULT_TABLES\s*=\s*\[\s*['"]goals['"],\s*['"]calendar_events['"],\s*['"]saved_urls['"]/);
  });

  it('reads SUPABASE_URL + SUPABASE_ANON_KEY (no service-role needed)', () => {
    expect(SCRIPT).toMatch(/process\.env\.SUPABASE_URL/);
    expect(SCRIPT).toMatch(/process\.env\.SUPABASE_ANON_KEY/);
  });

  it('requires --out and exits 2 when missing (no silent misroute)', () => {
    expect(SCRIPT).toMatch(/--out=<dir> is required/);
    expect(SCRIPT).toMatch(/if \(!flags\.out\)[\s\S]{0,120}process\.exit\(2\)/);
  });

  it('paginates the REST endpoint (limit/offset) so >1000-row tables are complete', () => {
    expect(SCRIPT).toMatch(/PAGE\s*=\s*1000/);
    expect(SCRIPT).toMatch(/limit=\$\{PAGE\}&offset=\$\{offset\}/);
  });

  it('writes a manifest with per-table row counts + sha256', () => {
    expect(SCRIPT).toMatch(/manifest\.tables\[table\]\s*=\s*\{[\s\S]*?rows:[\s\S]*?sha256:/);
    expect(SCRIPT).toMatch(/createHash\(['"]sha256['"]\)/);
    expect(SCRIPT).toMatch(/writeFileSync\(join\(snapDir, ['"]manifest\.json['"]\)/);
  });

  it('prunes snapshots older than --keep days (default 30)', () => {
    expect(SCRIPT).toMatch(/keep:\s*30/);
    expect(SCRIPT).toMatch(/function pruneOldSnapshots/);
    expect(SCRIPT).toMatch(/rmSync\(/);
  });

  it('names snapshot folders by local YYYY-MM-DD', () => {
    expect(SCRIPT).toMatch(/function todayLocal/);
    expect(SCRIPT).toMatch(/\/\^\\d\{4\}-\\d\{2\}-\\d\{2\}\$\//);
  });

  it('strips env-var whitespace pollution (historical trailing-space bug)', () => {
    expect(SCRIPT).toMatch(/\.replace\(\/\\\\n\$\/, ['"]['"]\)\.trim\(\)/);
  });
});

describe('db-export Mac mini cron templates', () => {
  it('wrapper + plist templates exist', () => {
    expect(repoExists('ops/bin/osborn-db-export.sh')).toBe(true);
    expect(repoExists('ops/launchd/com.osborn.db-export.plist')).toBe(true);
  });

  it('plist runs daily at 03:00, no RunAtLoad, no competing StartInterval', () => {
    const plist = repoFile('ops/launchd/com.osborn.db-export.plist');
    expect(plist).toMatch(/<key>StartCalendarInterval<\/key>/);
    expect(plist).toMatch(/<key>Hour<\/key>\s*<integer>3<\/integer>/);
    expect(plist).not.toMatch(/<key>StartInterval<\/key>/);
    expect(plist).not.toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
    expect(plist).toMatch(/\/Users\/osborn\/bin\/osborn-db-export\.sh/);
  });

  it('wrapper soft-fails (exit 0) when the backup SSD is unmounted', () => {
    const w = repoFile('ops/bin/osborn-db-export.sh');
    expect(w).toMatch(/backup volume not mounted/);
    expect(w.match(/if \[ ! -d "\$PARENT" \][\s\S]{0,160}exit 0/)).toBeTruthy();
  });

  it('wrapper invokes db-export.mjs with --out / --keep / --quiet + rotates its log', () => {
    const w = repoFile('ops/bin/osborn-db-export.sh');
    expect(w).toMatch(/scripts\/db-export\.mjs/);
    expect(w).toMatch(/--out="\$OUT"/);
    expect(w).toMatch(/--keep="\$KEEP"/);
    expect(w).toMatch(/--quiet/);
    expect(w).toMatch(/5242880/);
  });
});

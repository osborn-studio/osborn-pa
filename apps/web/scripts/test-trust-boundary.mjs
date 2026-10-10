#!/usr/bin/env node
// Four-layer trust-boundary gate (second-user design §3.6, package P0-g).
//   node apps/web/scripts/test-trust-boundary.mjs [--layer http,table,rpc,browser] [--update-baseline] [--only <substring>] [--verbose]
// Disposable local PostgreSQL 17 on 127.0.0.1:55439 built from the real migration chain, the real
// PostgREST binary, the real route modules and client components. No application credentials,
// no network beyond the loopback interface. See docs/operations/2026-10-11-trust-boundary-gate.md.
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabase, ownedTables } from './trust-boundary/lib/pg.mjs';
import { seedUsers } from './trust-boundary/lib/fixtures.mjs';
import { startLocalSupabase } from './trust-boundary/lib/supabase-local.mjs';
import { diffBaseline, updateBaseline, summarize, sortedBaseline } from './trust-boundary/lib/baseline.mjs';

const LAYERS = ['http', 'table', 'rpc', 'browser'];
const here = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(here, '..'), repoRoot = resolve(here, '../../..');
const baselinePath = resolve(here, 'trust-boundary/baseline.json');

function parseArgs(argv) {
  const options = { layers: LAYERS, update: false, only: null, verbose: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--layer') options.layers = String(argv[++i] || '').split(',').map(s => s.trim()).filter(Boolean);
    else if (arg.startsWith('--layer=')) options.layers = arg.slice(8).split(',').map(s => s.trim()).filter(Boolean);
    else if (arg === '--update-baseline') options.update = true;
    else if (arg === '--only') options.only = argv[++i] || null;
    else if (arg === '--verbose') options.verbose = true;
    else throw new Error(`unknown argument ${arg}`);
  }
  for (const layer of options.layers) if (!LAYERS.includes(layer)) throw new Error(`unknown layer ${layer}; expected ${LAYERS.join('|')}`);
  if (options.update && process.env.CI) throw new Error('--update-baseline is refused in CI: the baseline is reviewed and committed by hand');
  return options;
}

const options = parseArgs(process.argv.slice(2));
const log = (...args) => console.log(...args);
const verbose = options.verbose ? log : () => {};
const started = Date.now();
log(`trust-boundary gate: layers=${options.layers.join(',')}${options.only ? ` only=${options.only}` : ''}${options.update ? ' (updating baseline)' : ''}`);

const db = await createDatabase(repoRoot);
let supabase = null, exitCode = 1;
try {
  const { A, B, skipped } = seedUsers(db);
  const tables = ownedTables(db);
  verbose(`database ${db.name}: ${tables.length} owned tables, ${Object.keys(skipped).length} without a generic fixture row`);
  const results = [];
  if (options.layers.includes('http') || options.layers.includes('browser')) {
    supabase = await startLocalSupabase({ database: db.name, users: new Map([[A.email, { id: A.id, password: A.password }], [B.email, { id: B.id, password: B.password }]]), log: verbose });
  }
  // Layers share one database. The HTTP layer drives real routes that can write B-owned rows (e.g. B
  // saving A's URL through /api/knowledge-save), which a later layer would read as an "A marker" in B's
  // data. So the database-only layers always run first, on the pristine fixtures, whatever order
  // --layer lists them in.
  const RUN_ORDER = ['table', 'rpc', 'http', 'browser'];
  for (const layer of [...options.layers].sort((a, b) => RUN_ORDER.indexOf(a) - RUN_ORDER.indexOf(b))) {
    const t = Date.now();
    const mod = await import(`./trust-boundary/layers/${layer}.mjs`);
    const run = mod[`run${layer[0].toUpperCase()}${layer.slice(1)}Layer`];
    // Layers prefilter by candidate case ids; the exact substring filter here is what the baseline is scoped with.
    const produced = await run({ webRoot, repoRoot, db, tables, skipped, supabase, A, B, log: verbose, only: options.only });
    results.push(...produced.filter(r => !options.only || r.id.includes(options.only)));
    log(`${layer} layer: ${results.filter(r => r.layer === layer).length} cases in ${((Date.now() - t) / 1000).toFixed(1)}s`);
  }
  const previous = JSON.parse(await readFile(baselinePath, 'utf8').catch(() => '{}'));
  // Every baseline id starts with a layer name; anything else is an orphan that no run could ever compare.
  const orphans = Object.keys(previous).filter(id => !LAYERS.includes(id.split(':')[0]));
  if (orphans.length && !options.update) throw new Error(`baseline.json has ${orphans.length} entries with an unknown layer prefix (e.g. ${orphans[0]}); remove them or run --update-baseline`);
  for (const id of orphans) { delete previous[id]; log(`dropping orphaned baseline entry ${id}`); }
  const inScope = Object.fromEntries(Object.entries(previous).filter(([id]) => options.layers.includes(id.split(':')[0]) && (!options.only || id.includes(options.only))));
  if (options.update) {
    const kept = Object.fromEntries(Object.entries(previous).filter(([id]) => !(id in inScope)));
    const next = sortedBaseline({ ...kept, ...updateBaseline(inScope, results) });
    await writeFile(baselinePath, JSON.stringify(next, null, 2) + '\n');
    const unplanned = Object.entries(next).filter(([, e]) => e.package === 'UNPLANNED').map(([id]) => id);
    log(`baseline written: ${Object.keys(next).length} entries${unplanned.length ? `; ${unplanned.length} UNPLANNED entries need a package: ${unplanned.join(', ')}` : ''}`);
    exitCode = 0;
  } else {
    const { failures } = diffBaseline(inScope, results);
    for (const failure of failures) log(`FAIL ${failure.kind.padEnd(13)} ${failure.id}: ${failure.message}`);
    exitCode = failures.length ? 1 : 0;
  }
  const summary = summarize(options.update ? JSON.parse(await readFile(baselinePath, 'utf8')) : inScope, results);
  for (const [layer, counts] of Object.entries(summary)) {
    const ef = Object.entries(counts.expected_fail).map(([pkg, n]) => `${pkg}=${n}`).join(' ') || 'none';
    log(`${layer.padEnd(8)} pass=${counts.pass} expected_fail[${ef}] skip=${counts.skip}${counts.unbaselined ? ` unbaselined=${counts.unbaselined}` : ''}`);
  }
  log(`${exitCode === 0 ? 'PASS' : 'FAIL'}: trust-boundary gate in ${((Date.now() - started) / 1000).toFixed(1)}s`);
} finally {
  if (supabase) await supabase.stop();
  db.drop();
}
process.exit(exitCode);

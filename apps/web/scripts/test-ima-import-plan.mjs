import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, readFile, stat, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { planImaImport } from './ima-import-plan.mjs';

const sha = text => createHash('sha256').update(text).digest('hex');
const binding = { principal: '12345678-1234-4234-8234-123456789abc', project: 'https://pa.example' };
const source = (id, body = '原始正文', url = 'https://example.com/article') => ({ source_id: id, body, url, body_sha256: sha(body) });
const canonical = (id, body = '原始正文', extra = {}) => ({ id, source_ids: [], url: 'https://example.com/article', body_sha256: sha(body), ...extra });
const plan = (sources, records = []) => planImaImport({ ...binding, sources, canonical: { ...binding, records, snapshot_at: '2026-09-21T00:00:00Z' } });

test('classifies creates, exact reuse and missing bodies without changing inputs', () => {
  const input = [source('new', '新的正文', 'https://example.com/new'), source('old'), source('missing', '', 'https://example.com/missing')];
  const before = JSON.stringify(input);
  const result = plan(input, [canonical('item-1')]);
  assert.deepEqual(result.rows.map(x => x.action), ['create', 'reuse', 'needs_body']);
  assert.equal(result.rows[1].canonical_id, 'item-1');
  assert.equal(JSON.stringify(input), before);
  assert.equal(result.mode, 'shadow');
  assert.equal(result.production_ready, false);
});

test('same URL with changed body is a conflict, not silently reused', () => {
  assert.equal(plan([source('a', '更新正文')], [canonical('old')]).rows[0].reason, 'body_changed');
});

test('source identity and URL pointing to different records cannot select either', () => {
  const result = plan([source('a')], [canonical('one', '原始正文', { source_ids: ['a'], url: 'https://example.com/other' }), canonical('two')]);
  assert.equal(result.rows[0].reason, 'ambiguous_identity');
});

test('tombstones cannot be resurrected by a matching hash', () => {
  assert.equal(plan([source('a')], [canonical('one', '原始正文', { removed: true })]).rows[0].reason, 'removed_item');
});

test('identical new entries are grouped without inflating import counts', () => {
  const result = plan([source('a'), source('b')]);
  assert.deepEqual(result.rows.map(x => x.action), ['create', 'duplicate_in_batch']);
  assert.equal(result.rows[1].duplicate_of, 'a');
});

test('equal denied-page bodies from different URLs are not reusable identities', () => {
  const result = plan([source('a', 'Access denied', 'https://example.com/other')], [canonical('one', 'Access denied')]);
  assert.equal(result.rows[0].reason, 'url_mismatch');
  assert.equal(result.rows[0].match_basis, 'body');
  assert.equal(plan([source('a'), source('b', '原始正文', 'https://example.com/other')]).rows[1].reason, 'url_mismatch');
});

test('hash-only reuse and unknown coverage stay visible in the report', () => {
  const result = plan([source('a', '原始正文', null)], [canonical('one')]);
  assert.equal(result.rows[0].match_basis, 'body');
  assert.equal(result.rows[0].coverage, 'unknown');
  assert.equal(result.unknown_coverage_count, 1);
});

test('missing canonical hashes are not reported as changed bodies', () => {
  assert.equal(plan([source('a')], [canonical('one', '', { body_sha256: null })]).rows[0].reason, 'baseline_hash_missing');
});

test('all conflicting versions in the same source or URL group are held', () => {
  for (const records of [[source('a'), source('a', '别的正文')], [source('a'), source('b', '别的正文')]]) {
    assert.deepEqual(plan(records).rows.map(x => x.action), ['conflict', 'conflict']);
  }
});

test('body hashing is byte-exact and does not include normalization versions', () => {
  const a = source('a'); a.normalization_version = 'v1';
  const b = { ...a, normalization_version: 'v2' };
  assert.deepEqual(plan([a]).rows, plan([b]).rows);
  assert.equal(plan([source('a', '原始正文\r\n')], [canonical('one', '原始正文\n')]).rows[0].reason, 'body_changed');
  assert.equal(plan([source('a', '原始正文\r\n')]).rows[0].body_sha256, 'b36a52321cb5ee164a8ed5d85675692d29f0b877871c21948eff23ee3d626bf8');
  assert.equal(plan([source('a', '原始正文\r\n')]).rows[0].bytes, 14);
});

test('bad declared hash, incomplete coverage and unsupported media are held', () => {
  assert.equal(plan([{ ...source('a'), body_sha256: sha('wrong') }]).rows[0].reason, 'body_hash_mismatch');
  assert.equal(plan([{ ...source('a'), coverage: 'selection' }]).rows[0].action, 'needs_body');
  assert.equal(plan([{ ...source('a'), content_kind: 'ai_conversation' }]).rows[0].action, 'unsupported');
});

test('a different account or project baseline is rejected before classification', () => {
  for (const patch of [{ principal: 'different' }, { project: 'https://other.example' }]) {
    assert.throws(() => planImaImport({ ...binding, sources: [], canonical: { ...binding, ...patch, records: [], snapshot_at: '2026-09-21T00:00:00Z' } }), /BASELINE_BINDING_MISMATCH/);
  }
});

test('report omits private body, title, URL and local source path', () => {
  const report = JSON.stringify(plan([{ ...source('a'), title: 'PRIVATE_TITLE', source_path: '/secret/vault/note.md' }]));
  for (const secret of ['原始正文', 'PRIVATE_TITLE', 'example.com/article', '/secret/vault']) assert.equal(report.includes(secret), false);
});

test('invalid baseline and URL credentials fail closed', () => {
  assert.throws(() => plan([source('a')], [canonical('same'), canonical('same')]), /INVALID_BASELINE/);
  assert.equal(plan([source('a', '正文', 'https://user:password@example.com')]).rows[0].reason, 'invalid_url');
});

test('bounded inputs, malformed baseline hashes and invalid coverage fail closed', () => {
  assert.throws(() => plan(Array(10001).fill(source('a'))), /INVALID_INPUT/);
  assert.throws(() => plan([source('a')], [canonical('one', '', { body_sha256: 'bad' })]), /INVALID_BASELINE/);
  assert.equal(plan([source('a', 'a'.repeat(2 * 1024 * 1024 + 1))]).rows[0].reason, 'body_too_large');
  const invalid = plan([{ ...source('a'), coverage: { private: 'SECRET_BODY' } }]);
  assert.equal(invalid.rows[0].reason, 'invalid_coverage');
  assert.equal(JSON.stringify(invalid).includes('SECRET_BODY'), false);
  assert.throws(() => plan([{ ...source('a'), body: '\ud800' }]), /INVALID_SOURCE/);
});

test('import requires no configured service and performs no network I/O', () => {
  const url = new URL('./ima-import-plan.mjs', import.meta.url).href;
  const check = spawnSync(process.execPath, ['--input-type=module', '-e',
    `globalThis.fetch = () => { throw Error('UNEXPECTED_NETWORK'); }; await import(${JSON.stringify(url)});`], {
    encoding: 'utf8', env: { PATH: process.env.PATH },
  });
  assert.equal(check.status, 0, check.stderr);
  assert.equal(check.stdout, '');
});

test('CLI reports unresolved rows with exit 2, protects existing outputs, and runs through a symlink', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ima-plan-'));
  try {
    const input = join(dir, 'source.json'), baseline = join(dir, 'baseline.json'), output = join(dir, 'report.json');
    await writeFile(input, JSON.stringify([source('missing', '')]));
    await writeFile(baseline, JSON.stringify({ ...binding, snapshot_at: '2026-09-21T00:00:00Z', records: [] }));
    const link = join(dir, 'plan.mjs');
    await symlink(fileURLToPath(new URL('./ima-import-plan.mjs', import.meta.url)), link);
    const run = target => spawnSync(process.execPath, [link, input, baseline, target], {
      env: { ...process.env, IMA_PLAN_PRINCIPAL: binding.principal, IMA_PLAN_PROJECT: binding.project }, encoding: 'utf8',
    });
    const first = run(output);
    assert.equal(first.status, 2, first.stderr);
    assert.equal(JSON.parse(first.stdout).counts.needs_body, 1);
    assert.equal((await stat(output)).mode & 0o777, 0o600);
    const frozen = await readFile(output);
    const repeated = run(output);
    assert.equal(repeated.status, 1);
    assert.match(repeated.stderr, /OUTPUT_EXISTS/);
    assert.deepEqual(await readFile(output), frozen);
    const privatePath = join(dir, 'secret-file');
    await writeFile(privatePath, 'DO_NOT_CHANGE');
    const outputLink = join(dir, 'output-link');
    await symlink(privatePath, outputLink);
    assert.equal(run(outputLink).status, 1);
    assert.equal(await readFile(privatePath, 'utf8'), 'DO_NOT_CHANGE');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

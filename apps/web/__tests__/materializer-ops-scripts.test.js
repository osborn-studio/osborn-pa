// ops/bin materializer wrapper and enrollment (2026-10-06, knowledge loop item 2). Runs the real bash
// scripts against a temporary HOME with a stub "python" that records the environment it received.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const repo = path.resolve(import.meta.dirname, '../../..');
const runner = path.join(repo, 'ops/bin/osborn-pa-materializer.sh');
const enroll = path.join(repo, 'ops/bin/osborn-pa-materializer-enroll.sh');
const USER = '11111111-1111-4111-8111-111111111111';
const DEVICE = '22222222-2222-4222-8222-222222222222';
const TOKEN = 'T'.repeat(43);
let home, envFile, log, stub, record;

beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'pa-materializer-'));
  envFile = path.join(home, 'materializer.env');
  log = path.join(home, 'materializer.log');
  record = path.join(home, 'python-env.txt');
  stub = path.join(home, 'python');
  writeFileSync(stub, `#!/bin/bash\nenv | grep -E '^(KNOWLEDGE_MATERIALIZER|PA_MATERIALIZER|SUPABASE)' | sort > "${record}"\necho "$1" >> "${record}"\necho '{"attempted":0}'\nexit \${STUB_RC:-0}\n`);
  chmodSync(stub, 0o755);
  mkdirSync(path.join(home, 'vault-parent'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const writeEnv = (extra = '', mode = 0o600) => {
  writeFileSync(envFile, [`KNOWLEDGE_MATERIALIZER_VAULT=${path.join(home, 'vault-parent', 'PA-Canonical')}`, `KNOWLEDGE_MATERIALIZER_USER_ID=${USER}`,
    `KNOWLEDGE_MATERIALIZER_DEVICE_ID=${DEVICE}`, 'KNOWLEDGE_MATERIALIZER_EPOCH=1', 'PA_MATERIALIZER_ORIGIN=https://pa.example',
    `PA_MATERIALIZER_TOKEN=${TOKEN}`, extra].join('\n'));
  chmodSync(envFile, mode);
};
const run = (env = {}) => spawnSync('/bin/bash', [runner], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home,
  OSBORN_PA_MATERIALIZER_ENV: envFile, OSBORN_PA_MATERIALIZER_LOG: log, OSBORN_PA_PYTHON: stub, OSBORN_PA_MATERIALIZER_HOUR: '10',
  SUPABASE_SERVICE_ROLE_KEY: 'must-not-reach-python', ...env } });

describe('osborn-pa-materializer.sh', () => {
  it('runs the pending scan hourly and the full audit at 03, passing only the scoped configuration', () => {
    writeEnv();
    expect(run().status).toBe(0);
    const received = readFileSync(record, 'utf8');
    expect(received).toContain('KNOWLEDGE_MATERIALIZER_SCAN=pending');
    expect(received).toContain('KNOWLEDGE_MATERIALIZER_V2=on');
    expect(received).toContain('KNOWLEDGE_MATERIALIZER_TRANSPORT=scoped');
    expect(received).toContain(`PA_MATERIALIZER_TOKEN=${TOKEN}`);
    expect(received).not.toContain('SUPABASE_SERVICE_ROLE_KEY');
    expect(received).toMatch(/apps\/web\/scripts\/knowledge-materialize\.py\n$/);
    expect(run({ OSBORN_PA_MATERIALIZER_HOUR: '03' }).status).toBe(0);
    expect(readFileSync(record, 'utf8')).toContain('KNOWLEDGE_MATERIALIZER_SCAN=full');
    const logged = readFileSync(log, 'utf8');
    expect(logged).toContain('scan=pending'); expect(logged).toContain('scan=full');
    expect(logged).not.toContain(TOKEN);
  });
  it('treats "errors or more work" (exit 2) as a normal hourly outcome and keeps other failures', () => {
    writeEnv();
    expect(run({ STUB_RC: '2' }).status).toBe(0);
    expect(run({ STUB_RC: '1' }).status).toBe(1);
  });
  it.each([
    ['missing', () => {}],
    ['group/world readable', () => writeEnv('', 0o644)],
    ['a symlink', () => { writeEnv(); symlinkSync(envFile, path.join(home, 'link.env')); envFile = path.join(home, 'link.env'); }],
    ['an unknown key', () => writeEnv('SUPABASE_SERVICE_ROLE_KEY=x')],
    ['a malformed line', () => writeEnv('not a key value line')],
    ['incomplete', () => { writeFileSync(envFile, `KNOWLEDGE_MATERIALIZER_USER_ID=${USER}\n`); chmodSync(envFile, 0o600); }],
  ])('refuses an env file that is %s (exit 78, no run)', (_name, setup) => {
    setup();
    expect(run().status).toBe(78);
    expect(existsSync(record)).toBe(false);
  });
  it('skips quietly when the vault volume is not mounted', () => {
    writeEnv();
    rmSync(path.join(home, 'vault-parent'), { recursive: true });
    expect(run().status).toBe(0);
    expect(existsSync(record)).toBe(false);
    expect(readFileSync(log, 'utf8')).toContain('not mounted');
  });
});

describe('osborn-pa-materializer-enroll.sh', () => {
  const doEnroll = (env = {}) => spawnSync('/bin/bash', [enroll], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home,
    OSBORN_PA_MATERIALIZER_ENV: envFile, OSBORN_PA_MATERIALIZER_VAULT: path.join(home, 'vault-parent', 'PA-Canonical'),
    OSBORN_PA_USER_ID: USER, OSBORN_PA_EPOCH: '1', ...env } });
  it('writes a private env file, creates the empty vault and prints only the token hash', () => {
    const out = doEnroll();
    expect(out.status).toBe(0);
    expect(statSync(envFile).mode & 0o777).toBe(0o600);
    const values = Object.fromEntries(readFileSync(envFile, 'utf8').trim().split('\n').map(line => line.split(/=(.*)/s).slice(0, 2)));
    expect(values.PA_MATERIALIZER_TOKEN).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(out.stdout).not.toContain(values.PA_MATERIALIZER_TOKEN);
    expect(out.stdout).toContain(`TOKEN_SHA256=${createHash('sha256').update(values.PA_MATERIALIZER_TOKEN).digest('hex')}`);
    expect(out.stdout).toContain(`DEVICE_ID=${values.KNOWLEDGE_MATERIALIZER_DEVICE_ID}`);
    const window = Object.fromEntries(out.stdout.trim().split('\n').map(l => l.split('=')));
    expect(Number(window.EXPIRES_AT) - Number(window.NOT_BEFORE)).toBe(90 * 86400);
    expect(statSync(path.join(home, 'vault-parent', 'PA-Canonical')).isDirectory()).toBe(true);
    // The wrapper accepts exactly what enrollment wrote.
    expect(run().status).toBe(0);
  });
  it('never overwrites an existing env file and refuses a non-empty vault or bad input', () => {
    expect(doEnroll().status).toBe(0);
    const before = readFileSync(envFile, 'utf8');
    expect(doEnroll().status).toBe(1);
    expect(readFileSync(envFile, 'utf8')).toBe(before);
    rmSync(envFile);
    writeFileSync(path.join(home, 'vault-parent', 'PA-Canonical', 'note.md'), 'x');
    expect(doEnroll().status).toBe(1);
    expect(existsSync(envFile)).toBe(false);
    for (const bad of [{ OSBORN_PA_USER_ID: 'nope' }, { OSBORN_PA_EPOCH: '-1' }, { OSBORN_PA_GRANT_DAYS: '91' }, { OSBORN_PA_ORIGIN: 'http://pa.example' }]) {
      expect(doEnroll(bad).status).toBe(1);
    }
  });
});

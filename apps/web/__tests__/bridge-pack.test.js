import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildSourcePack, verifySourcePack } from '../app/api/lib/bridge/pack.js';
import { readPackDirectory, writePackDirectory } from '../app/api/lib/bridge/files.js';
import { sha256, canonicalize, digest } from '../app/api/lib/bridge/json.js';
import { validate } from '../app/api/lib/bridge/contracts.js';
import { sample } from '../scripts/bridge/fixture.js';
describe('source pack trust boundary', () => {
  it('re-export preserves content digest while action ID changes', () => {
    const args = sample(), a = buildSourcePack(args), b = buildSourcePack({ ...args, now: new Date(+args.now+1000) });
    expect(a.manifest.pack_id).not.toBe(b.manifest.pack_id);
    expect(a.manifest.payload_digest).toBe(b.manifest.payload_digest);
    expect(verifySourcePack(a.files, args).status).toBe('accepted');
  });
  it('requires an independently trusted config and separate purpose grants', () => {
    const a = sample(), p = buildSourcePack(a);
    expect(() => verifySourcePack(p.files, { ...a, trustedConfig: null })).toThrow('policy_blocked');
    expect(() => verifySourcePack(p.files, { ...a, purpose: 'external_model_processing' })).toThrow('policy_blocked');
    expect(() => verifySourcePack(p.files, { ...a, scope: { ...a.scope, user_id: randomUUID() } })).toThrow('scope_denied');
    expect(() => verifySourcePack(p.files, { ...a, now: new Date('2028-01-01') })).toThrow('policy_blocked');
  });
  it('a denied policy cannot authorize any purpose, and old grants cannot authorize a new workspace', () => {
    const a=sample(); a.trustedConfig.rights.redistribution='denied';
    a.trustedConfig.rights.external_processing='allowlisted';a.trustedConfig.rights.allowed_processors=['external'];
    a.trustedConfig.grant.purpose='external_model_processing';a.trustedConfig.grant.recipient_system='external';
    expect(() => buildSourcePack({...a,purpose:'external_model_processing',recipient:'external'})).toThrow('policy_blocked');
    a.trustedConfig.rights.redistribution='allowed';
    expect(() => buildSourcePack({...a,scope:{...a.scope,workspace_id:randomUUID()},purpose:'external_model_processing',recipient:'external'})).toThrow('scope_denied');
  });
  it('detects raw corruption, schema drift, unsupported versions, and traversal', () => {
    const a = sample(), p = buildSourcePack(a);
    expect(() => verifySourcePack({ ...p.files, 'snapshots/raw.txt': 'tampered' }, a)).toThrow('hash_mismatch');
    expect(() => verifySourcePack({ ...p.files, '../secret.txt': 'x' }, a)).toThrow('invalid_path');
    expect(() => verifySourcePack({ ...p.files, 'manifest.json': canonicalize({ ...p.manifest, schema_version:'2.0' }) }, a)).toThrow('unsupported_version');
    expect(() => verifySourcePack({ ...p.files, 'manifest.json': canonicalize({ ...p.manifest, unknown: true }) }, a)).toThrow('invalid_schema');
  });
  it('never treats unavailable content as a summary/fulltext', () => {
    const a = sample(); a.rawText = null;
    Object.assign(a.record.source_version, { extraction_status:'content_unavailable',snapshot_ref:null,raw_sha256:null,normalized_text_sha256:null });
    a.record.source_ref.raw_sha256=null;
    expect(buildSourcePack(a).manifest.payload_manifest).toHaveLength(1);
    expect(() => buildSourcePack({ ...a,rawText:'summary' })).toThrow('invalid_schema');
  });
  it('rejects withdrawn, denied and wrong selectors', () => {
    const a = sample(); a.record.withdrawn_at=a.now.toISOString(); expect(() => buildSourcePack(a)).toThrow('source_withdrawn');
    a.record.withdrawn_at=null; a.trustedConfig.rights.redistribution='denied'; expect(() => buildSourcePack(a)).toThrow('policy_blocked');
    a.trustedConfig.rights.redistribution='allowed'; a.trustedConfig.grant.input_selector={source_ids:[],domains:['evil-example.org']}; expect(() => buildSourcePack(a)).toThrow('scope_denied');
  });
  it('validates in a clean directory and rejects symlinks, hardlinks and excess bytes', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(),'pa-pack-test-'));
    try {
      const a=sample(), p=buildSourcePack(a), dest=path.join(root,'pack');
      await writePackDirectory(dest,p.files);
      expect(verifySourcePack(await readPackDirectory(dest),a).status).toBe('accepted');
      await fs.symlink('/etc/hosts',path.join(dest,'escape.txt'));
      await expect(readPackDirectory(dest)).rejects.toThrow('invalid_path');
      await fs.unlink(path.join(dest,'escape.txt'));
      await fs.link(path.join(dest,'source.json'),path.join(dest,'hard.json'));
      await expect(readPackDirectory(dest)).rejects.toThrow('input_limit');
      expect(() => verifySourcePack({...p.files,'large.txt':'x'.repeat(2097153)},a)).toThrow('input_limit');
    } finally { await fs.rm(root,{recursive:true,force:true}); }
  });
  it('freezes core schemas and only permits namespaced extensions', () => {
    const a=sample(); expect(() => validate('SourceRef',{...a.record.source_ref,unknown:1})).toThrow();
    expect(() => validate('SourceRef',{...a.record.source_ref,extensions:{'brain.mapping':'x'}})).not.toThrow();
    expect(() => validate('SourceRef',{...a.record.source_ref,extensions:{mapping:'x'}})).toThrow();
  });
});

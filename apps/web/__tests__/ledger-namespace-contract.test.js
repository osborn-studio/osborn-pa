import {describe,expect,it} from 'vitest';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {TOMBSTONE_NAMESPACE,tombstoneHash} from '../app/api/lib/brain-reading/ledger.js';

// Cross-repo guard (osborn-studio/osborn-brain#71): PA verifies tombstones in the namespace Brain writes.
const BRAIN_CLIENT='/Volumes/AIMATE_WORK/Developer/CodeX/Osborn-brain-ops/src/security/ledger-client.ts';
const present=fs.existsSync(BRAIN_CLIENT);
if(!present)console.warn(`ledger-namespace-contract: skipped, ${BRAIN_CLIENT} not found`);

const hex=c=>c.repeat(64);
const vector={seq:7,namespace:'brain',op_id:'11111111-2222-4333-8444-555555555555',subject:hex('a'),prev_head_hash:hex('b'),log_head_hash:hex('c'),created_at:'2026-10-21T09:48:38.226943Z'};

describe('PA/Brain ledger namespace contract',()=>{
 it('PA constant is the fixed string brain',()=>{expect(TOMBSTONE_NAMESPACE).toBe('brain');});
 it.skipIf(!present)('equals Brain BRAIN_NAMESPACE and hashes identically to Brain ledgerHash',()=>{
  const src=fs.readFileSync(BRAIN_CLIENT,'utf8');
  const m=src.match(/export const BRAIN_NAMESPACE\s*=\s*"([^"]+)"/);
  expect(m,'BRAIN_NAMESPACE not found in ledger-client.ts').toBeTruthy();
  expect(TOMBSTONE_NAMESPACE).toBe(m[1]);
  // Brain's ledgerHash recipe, asserted textually and re-implemented.
  expect(src).toMatch(/\[\s*r\.seq,\s*r\.namespace,\s*r\.op_id,\s*r\.subject,\s*r\.prev_head_hash,\s*r\.log_head_hash,\s*r\.created_at,?\s*\]\.join\("\\n"\)/);
  const r=vector;
  const brainHash=createHash('sha256').update([r.seq,r.namespace,r.op_id,r.subject,r.prev_head_hash,r.log_head_hash,r.created_at].join('\n')).digest('hex');
  expect(tombstoneHash({...vector,namespace:m[1]})).toBe(brainHash);
 });
});

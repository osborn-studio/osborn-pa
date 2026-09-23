import { describe, it, expect, vi } from 'vitest';
import {importResult} from '../app/api/lib/bridge/reader.js';
import { readPackDirectory } from '../app/api/lib/bridge/files.js';
import { verifyResultPack, requireDailyBaseline, RESULT_CONTRACT_DIGEST } from '../app/api/lib/bridge/result-pack.js';
const root = new URL('../../../docs/handoffs/pa-brain-s3/upstream/result-pack/', import.meta.url).pathname;
describe('S2 frozen result contract', () => {
  it('accepts the independent metadata-only fixture but never a daily card', async () => {
    const pack = verifyResultPack(await readPackDirectory(root));
    expect(RESULT_CONTRACT_DIGEST).toBe('f787e385e81274eec7b6a89b99b1ee0a459196482bc06d608b63399adf4d8388');
    expect(pack.displayText).toBe(null);
    expect(() => requireDailyBaseline(pack, {ownerScope: pack.result.owner_scope, now: new Date(), trustedDisplayConfigs: []})).toThrow('not_daily_baseline');
  });
  it('does not cache fixture content or let shadow affect the daily read model', async()=>{
    vi.stubEnv('PA_BRIDGE_ENABLED','on');vi.stubEnv('PA_READER_BRIDGE_ENABLED','on');vi.stubEnv('PA_READER_BRIDGE_DEPLOYMENT','local_conformance');
    try {
      const sb={rpc:async name=>({data:name==='pa_bridge_ready'?{ready:true,version:'1.0',canonical_reader:true}:true}),from:vi.fn()};
      const files=await readPackDirectory(root),pack=verifyResultPack(files);
      await expect(importResult(sb,pack.result.owner_scope.user_id,files)).rejects.toThrow('not_daily_baseline');
      expect(sb.from).not.toHaveBeenCalled();
    }finally{vi.unstubAllEnvs();}
  });
  it('rejects altered bytes', async () => {
    const files = await readPackDirectory(root); files['result.json'] = Buffer.from('{}');
    expect(() => verifyResultPack(files)).toThrow('hash_mismatch');
  });
});

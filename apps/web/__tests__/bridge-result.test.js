import { describe, it, expect } from 'vitest';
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
  it('rejects altered bytes', async () => {
    const files = await readPackDirectory(root); files['result.json'] = Buffer.from('{}');
    expect(() => verifyResultPack(files)).toThrow('hash_mismatch');
  });
});

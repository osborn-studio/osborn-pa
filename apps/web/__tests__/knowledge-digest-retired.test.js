import { expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { generateDigestOnSave } from '../app/api/lib/knowledge/supabase.js';
it('retires background work without inspecting arguments or touching network',async()=>{
 const fetcher=vi.spyOn(globalThis,'fetch').mockRejectedValue(new Error('must not call'));
 const poison=new Proxy({}, {get(){throw new Error('must not inspect input');}});
 expect(await generateDigestOnSave(poison,poison)).toEqual({ok:false,state:'retired',code:'DIGEST_AUTOMATION_RETIRED'});
 expect(fetcher).not.toHaveBeenCalled();fetcher.mockRestore();
});
it('batch exits retired with explicit incomplete migration even with an empty environment',()=>{
 let result;try {execFileSync(process.execPath,['scripts/backfill-digests.mjs'],{env:{},encoding:'utf8'});}catch(error){result=error;}
 expect(result.status).toBe(2);expect(JSON.parse(result.stdout)).toMatchObject({state:'retired',migration_complete:false});
});

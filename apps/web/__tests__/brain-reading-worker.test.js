import {it,expect} from 'vitest';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {runPolicy} from '@osborn/brain-reading-runtime';
it('worker receives no ambient secrets or exec arguments',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'reading-worker-env-'));
 try{const path=join(dir,'probe.mjs');await writeFile(path,"import {parentPort} from 'node:worker_threads';parentPort.postMessage({ok:true,result:{environment:Object.keys(process.env),args:process.execArgv}})");
  expect(await runPolicy({}, {workerPath:path})).toEqual({environment:[],args:[]});
 }finally{await rm(dir,{recursive:true,force:true});}
});
it('worker hang terminates with bounded generic error and no source disclosure',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'reading-worker-limit-'));
 try{const path=join(dir,'hang.mjs');await writeFile(path,'while(true){}');
  await expect(runPolicy({}, {workerPath:path,timeout:100})).rejects.toMatchObject({code:'POLICY_TIMEOUT',status:503});
  await writeFile(path,"throw new Error('private-source-secret')");
  await expect(runPolicy({}, {workerPath:path})).rejects.toMatchObject({code:'POLICY_UNAVAILABLE',message:'POLICY_UNAVAILABLE'});
 }finally{await rm(dir,{recursive:true,force:true});}
});

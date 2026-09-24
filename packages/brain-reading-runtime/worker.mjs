import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {parentPort,workerData} from 'node:worker_threads';
import {REGISTRY,BASELINE} from './registry.mjs';
try {
 const entry=REGISTRY.find(x=>x.artifact===(workerData.artifact??BASELINE));if(!entry)throw new Error('POLICY_NOT_BUNDLED');
 const source=readFileSync(new URL(import.meta.resolve(entry.package)));
 if(createHash('sha256').update(source).digest('hex')!==entry.bundle)throw new Error('POLICY_NOT_BUNDLED');
 const {recommend,manifest,runGoldenFixtures}=await import('data:text/javascript;base64,'+source.toString('base64'));
 if(manifest.policy_version!==entry.version)throw new Error('POLICY_NOT_BUNDLED');
 runGoldenFixtures();
 parentPort.postMessage(workerData.kind==='golden'?{ok:true,manifest,golden:runGoldenFixtures()}:{ok:true,result:recommend(workerData.input)});
}catch(e){parentPort.postMessage({ok:false,code:e?.message==='POLICY_NOT_BUNDLED'?'POLICY_NOT_BUNDLED':'POLICY_INPUT_REJECTED'});}

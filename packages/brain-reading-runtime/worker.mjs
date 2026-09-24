import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {parentPort,workerData} from 'node:worker_threads';
try {
 const source=readFileSync(new URL(import.meta.resolve('@osborn/brain-reading-policy')));
 if(createHash('sha256').update(source).digest('hex')!=='05336f554f65f14567b05198874ffea96daaf07672b406393e3ab335d6218dd8')throw new Error('POLICY_NOT_BUNDLED');
 const {recommend,manifest,runGoldenFixtures}=await import('@osborn/brain-reading-policy');
 runGoldenFixtures();
 parentPort.postMessage(workerData.kind==='golden'?{ok:true,manifest,golden:runGoldenFixtures()}:{ok:true,result:recommend(workerData.input)});
}catch(e){parentPort.postMessage({ok:false,code:e?.message==='POLICY_NOT_BUNDLED'?'POLICY_NOT_BUNDLED':'POLICY_INPUT_REJECTED'});}

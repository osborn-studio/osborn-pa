import {Worker} from 'node:worker_threads';
export function runPolicy(input,{timeout=5000,workerPath=new URL('./worker.mjs',import.meta.url)}={}) {
 return new Promise((resolve,reject)=>{
  const worker=new Worker(workerPath,{workerData:{input},env:{},execArgv:[],argv:[],stdout:true,stderr:true,resourceLimits:{maxOldGenerationSizeMb:256,maxYoungGenerationSizeMb:32,stackSizeMb:4}});
  worker.stdout.resume();worker.stderr.resume();
  let done=false;const finish=(error,result)=>{if(done)return;done=true;clearTimeout(timer);worker.terminate().then(()=>{if(error)reject(Object.assign(new Error(error),{code:error,status:503}));else resolve(result);},()=>reject(Object.assign(new Error('POLICY_UNAVAILABLE'),{code:'POLICY_UNAVAILABLE',status:503})));};
  const timer=setTimeout(()=>finish('POLICY_TIMEOUT'),timeout);
  worker.on('error',()=>finish('POLICY_UNAVAILABLE'));worker.on('exit',()=>finish('POLICY_UNAVAILABLE'));
  worker.on('message',m=>m.ok?finish(null,m.result):finish(m.code==='POLICY_NOT_BUNDLED'?'POLICY_NOT_BUNDLED':'POLICY_INPUT_REJECTED'));
 });
}

import { spawn } from 'node:child_process';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, join } from 'node:path';

// Repeatable developer gate. This does not authorize production rollout or
// replace real-device, staging restore, or one-share channel acceptance.
const root=resolve(new URL('..',import.meta.url).pathname);
const manifest=JSON.parse(await readFile(join(root,'package.json'),'utf8'));
if(manifest.name!=='osborn-pa') throw new Error('WRONG_WORKSPACE');
if(Number(process.versions.node.split('.')[0])!==22) throw new Error('Use Node.js 22 to match CI');
const directory=resolve(root,'docs/knowledge-implementation/evidence/foundation-validation',new Date().toISOString().replaceAll(':','-'));
await mkdir(directory,{recursive:true});
const commands=[
  ['workspace','npm',['run','ci:all']],
  ['database','node',['apps/web/scripts/test-knowledge-db.mjs']],
  ['score-worker','node',['apps/web/scripts/test-knowledge-score-jobs-db.mjs']],
  ['policy','node',['apps/web/scripts/test-knowledge-policy-db.mjs']],
  ['capture','node',['apps/web/scripts/test-knowledge-capture-db.mjs']],
  ['browser','node',['apps/web/scripts/test-knowledge-reader-ui.mjs']],
  ['build','npm',['run','build','--workspace','human-calendar']],
];
const report={scope:'local foundation; not production or real-device acceptance',started_at:new Date().toISOString(),
  commit:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),checks:[],passed:false};
let active;
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>active?.kill(signal));
for(const [name,bin,args] of commands){
  const started=Date.now();
  const code=await new Promise(resolveRun=>{
    const log=createWriteStream(join(directory,name+'.log'));
    active=spawn(bin,args,{cwd:root,env:{...process.env,KNOWLEDGE_READER_V2:'owner',KNOWLEDGE_UI_EVIDENCE:join(directory,'browser')},stdio:['ignore','pipe','pipe']});
    active.stdout.pipe(log,{end:false});active.stderr.pipe(log,{end:false});
    active.on('error',()=>log.end(()=>resolveRun(1)));
    active.on('close',value=>log.end(()=>resolveRun(value??1)));
  });
  report.checks.push({name,exit_code:code,duration_ms:Date.now()-started});
  console.log(name+': '+(code===0?'passed':'failed'));
  if(code!==0)break;
}
report.finished_at=new Date().toISOString();
report.passed=report.checks.length===commands.length&&report.checks.every(check=>check.exit_code===0);
await writeFile(join(directory,'validation.json'),JSON.stringify(report,null,2)+'\n');
console.log('Evidence: '+directory);
process.exitCode=report.passed?0:1;

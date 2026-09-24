import { spawn } from 'node:child_process';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve, join, dirname, delimiter } from 'node:path';
import { finished } from 'node:stream/promises';

// Repeatable developer gate. This does not authorize production rollout or
// replace real-device, staging restore, or one-share channel acceptance.
const root=resolve(new URL('..',import.meta.url).pathname);
const manifest=JSON.parse(await readFile(join(root,'package.json'),'utf8'));
if(manifest.name!=='osborn-pa') throw new Error('WRONG_WORKSPACE');
if(![22,24].includes(Number(process.versions.node.split('.')[0]))) throw new Error('Use Node.js 22 or 24 to match CI');
const directory=resolve(root,'docs/knowledge-implementation/evidence/foundation-validation',new Date().toISOString().replaceAll(':','-'));
await mkdir(directory,{recursive:true});
// Pin child interpreters and npm's nested scripts to the attested runtime.
const childPath = dirname(process.execPath) + delimiter + (process.env.PATH || '');
const commands=[
  ['workspace','npm',['run','ci:all']],
  ['database','node',['apps/web/scripts/test-knowledge-db.mjs']],
  ['score-worker','node',['apps/web/scripts/test-knowledge-score-jobs-db.mjs']],
  ['policy','node',['apps/web/scripts/test-knowledge-policy-db.mjs']],
  ['capture','node',['apps/web/scripts/test-knowledge-capture-db.mjs']],
  ['life-completion','node',['apps/web/scripts/test-life-completion-db.mjs'],{PA_TEST_COMPLETION_V2:''}],
  ['life-completion-upgraded-v1','node',['apps/web/scripts/test-life-completion-db.mjs'],{PA_TEST_COMPLETION_V2:'1'}],
  ['life-completion-v2','node',['apps/web/scripts/test-life-completion-v2-db.mjs']],
  ['legacy-gui','node',['apps/web/scripts/test-legacy-gui-ui.mjs']],
  ['browser','node',['apps/web/scripts/test-knowledge-reader-ui.mjs']],
  ['sidebar',process.platform === 'linux' ? 'xvfb-run' : 'node',process.platform === 'linux'
    ? ['-a',process.execPath,'apps/web/scripts/test-sidebar-ui.mjs'] : ['apps/web/scripts/test-sidebar-ui.mjs']],
  ['build','npm',['run','build','--workspace','human-calendar']],
];
const report={scope:'local foundation; not production or real-device acceptance',started_at:new Date().toISOString(),
  node_version:process.version,node_executable:process.execPath,
  commit:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),checks:[],passed:false};
let active;
let interrupted;
const signalHandlers=new Map(['SIGINT','SIGTERM'].map(signal=>[signal,()=>{
  interrupted=signal;
  active?.kill(signal);
}]));
for(const [signal,handler] of signalHandlers)process.on(signal,handler);
async function runCommand(name,bin,args,stageEnv={}){
  let failure;
  let child;
  const fail=error=>{failure??=error.message;child?.kill();};
  const log=createWriteStream(join(directory,name+'.log'));
  log.on('error',fail);
  // Observe immediately so an early open/write failure cannot reject unhandled.
  const logClosed=finished(log,{cleanup:true}).catch(fail);
  let code=1;
  let signal;
  try{
    child=spawn(bin === 'node' ? process.execPath : bin,args,{cwd:root,env:{...process.env,...stageEnv,PATH:childPath,KNOWLEDGE_READER_V2:'owner',RESIZABLE_SHELL_HEADED:'1',RESIZABLE_SHELL_ARTIFACT_DIR:join(directory,'browser/sidebar'),KNOWLEDGE_UI_EVIDENCE:join(directory,'browser')},stdio:['ignore','pipe','pipe']});
    active=child;
    child.on('error',fail);
    child.stdout.on('error',fail);child.stderr.on('error',fail);
    child.stdout.pipe(log,{end:false});child.stderr.pipe(log,{end:false});
    // A spawn error is followed by close; only close settles child completion.
    [code,signal]=await new Promise(resolveRun=>child.once('close',(value,exitSignal)=>resolveRun([value??1,exitSignal])));
  }catch(error){fail(error);}
  finally{
    active=undefined;
    log.end();
    await logClosed;
    child?.stdout.unpipe(log);child?.stderr.unpipe(log);
    child?.removeListener('error',fail);
    child?.stdout.removeListener('error',fail);child?.stderr.removeListener('error',fail);
    log.removeListener('error',fail);
  }
  return {exit_code:failure||interrupted?1:code,...(failure?{error:failure}:{}),...(signal||interrupted?{signal:signal||interrupted}:{})};
}
try{
for(const [name,bin,args,stageEnv] of commands){
  if(interrupted) break;
  const started=Date.now();
  const result=await runCommand(name,bin,args,stageEnv);
  report.checks.push({name,...result,duration_ms:Date.now()-started});
  console.log(name+': '+(result.exit_code===0?'passed':'failed'));
  if(result.exit_code!==0)break;
}
}finally{
  for(const [signal,handler] of signalHandlers)process.removeListener(signal,handler);
}
report.finished_at=new Date().toISOString();
report.passed=report.checks.length===commands.length&&report.checks.every(check=>check.exit_code===0);
await writeFile(join(directory,'validation.json'),JSON.stringify(report,null,2)+'\n');
console.log('Evidence: '+directory);
process.exitCode=report.passed?0:1;

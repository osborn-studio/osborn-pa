import { spawn } from 'node:child_process';
import { readFileSync, mkdirSync, createWriteStream } from 'node:fs';
import { resolve, join } from 'node:path';

// Explicit local-command executor: osstack's built-in Codex adapter currently
// defaults to read-only. This runner requests workspace-write for coding and
// initializes each isolated checkout before execution and verification.
const [taskFile,evidenceDirectory]=process.argv.slice(2);
if(!taskFile||!evidenceDirectory) throw new Error('Usage: osstack-coding-task.mjs TASK_JSON EVIDENCE_DIRECTORY');
const task=JSON.parse(readFileSync(resolve(taskFile),'utf8'));
if(typeof task.prompt!=='string') throw new Error('Task prompt missing');
const evidence=resolve(evidenceDirectory);
mkdirSync(evidence,{recursive:true});
const run=(bin,args,{input,log}={})=>new Promise((resolveRun,reject)=>{
  const output=createWriteStream(join(evidence,log));
  const processHandle=spawn(bin,args,{cwd:process.cwd(),stdio:['pipe','pipe','pipe'],env:process.env});
  processHandle.stdout.pipe(output,{end:false}); processHandle.stderr.pipe(output,{end:false});
  processHandle.stdin.end(input??'');
  processHandle.on('error',reject);
  processHandle.on('close',code=>output.end(()=>resolveRun(code??1)));
});
let code=await run('npm',['ci','--no-audit','--no-fund'],{log:'install.log'});
if(code!==0) process.exit(code);
code=await run('codex',['-a','never','exec','--json','--sandbox','workspace-write','--skip-git-repo-check','-C',process.cwd(),'-'],
  {input:task.prompt+'\n\nThis is an isolated osstack coding worktree. Dependencies are installed. Implement the scoped files; the parent osstack process handles commits if git metadata is outside the writable sandbox. Do not spawn more agents. Run actual tests, not a plan-only response.\n',log:'builder.jsonl'});
process.exitCode=code;

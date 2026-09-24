import {readFile,mkdtemp,mkdir,copyFile,rm,lstat,readlink,symlink} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {resolve,dirname,relative,join} from 'node:path';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
const root=resolve('.'),trace=resolve('apps/web/.next/server/app/api/brain-reading/route.js.nft.json');
const files=JSON.parse(await readFile(trace,'utf8')).files;
const temp=await mkdtemp(join(tmpdir(),'brain-policy-traced-'));
try{
 for(const f of files){const source=resolve(dirname(trace),f),rel=relative(root,source);assert.ok(!rel.startsWith('..')&&!rel.split('/').some(s=>s.startsWith('.env')));const to=join(temp,rel);await mkdir(dirname(to),{recursive:true});if((await lstat(source)).isSymbolicLink())await symlink(await readlink(source),to);else await copyFile(source,to);}
 const worker=join(temp,'node_modules/@osborn/brain-reading-runtime/worker.mjs');
 const expected=JSON.parse(await readFile('node_modules/@osborn/brain-reading-policy/golden-result.json','utf8'));
 const script=`const {Worker}=require('node:worker_threads');const w=new Worker(process.argv[1],{env:{},workerData:{kind:'golden'},execArgv:[]});const t=setTimeout(()=>{w.terminate();process.exit(2)},5000);w.on('error',()=>process.exit(3));w.on('message',m=>{clearTimeout(t);process.stdout.write(JSON.stringify(m));w.terminate()});`;
 const actual=JSON.parse(execFileSync(process.execPath,['-e',script,worker],{cwd:temp,encoding:'utf8'}));assert.equal(actual.ok,true);assert.deepEqual(actual.golden,expected);
 const artifact=await readFile('apps/web/vendor/osborn-brain-reading-policy-1.0.0.tgz');assert.equal(createHash('sha256').update(artifact).digest('hex'),'a11fc45829358ffb3af8d9ff883c8a5ec6ac7db84b07ab1da05fddb135bc4b02');
 for(const f of ['index.mjs','worker.mjs','package.json'])assert.equal(await readFile('packages/brain-reading-runtime/'+f,'utf8'),await readFile('node_modules/@osborn/brain-reading-runtime/'+f,'utf8'));
 console.log(`PASS: traced artifact copied to clean directory, real worker golden on ${process.version}, pinned policy hash and runtime source/package equality`);
}finally{await rm(temp,{recursive:true,force:true});}

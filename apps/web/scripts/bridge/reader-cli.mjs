#!/usr/bin/env node
// Deployment-neutral file adapter. No local Brain host/database defaults.
import fs from 'node:fs/promises';
import {readPackDirectory,writePackDirectory} from '../../app/api/lib/bridge/files.js';
import {parseStrict,fail} from '../../app/api/lib/bridge/json.js';
import {verifyCandidatePack} from '../../app/api/lib/bridge/candidate-pack.js';
import {verifyResultPack} from '../../app/api/lib/bridge/result-pack.js';
const [command,...args]=process.argv.slice(2);
try{
 if(command==='verify-result'){console.log(JSON.stringify({status:'accepted',result:verifyResultPack(await readPackDirectory(args[0])).result}));}
 else if(command==='result-transport'){
  const files=await readPackDirectory(args[0]);verifyResultPack(files);
  await fs.writeFile(args[1],JSON.stringify({files:Object.fromEntries(Object.entries(files).map(([p,b])=>[p,b.toString('utf8')]))}),{flag:'wx',mode:0o600});console.log('created');
 }else if(command==='verify-candidate'){
  const config=parseStrict(await fs.readFile(args[1]));
  const input=await fs.stat(args[0]);const files=input.isDirectory()?await readPackDirectory(args[0]):parseStrict(await fs.readFile(args[0])).files;
  console.log(JSON.stringify(verifyCandidatePack(files,{trustedConfig:config,scope:config.grant.scope,allowFixture:args[2]==='--fixture'})));
 }else if(command==='unpack-candidate'){
  const input=parseStrict(await fs.readFile(args[0])),config=parseStrict(await fs.readFile(args[2]));verifyCandidatePack(input.files,{trustedConfig:config,scope:config.grant.scope});await writePackDirectory(args[1],input.files);console.log('created');
 }else{
  const url=process.env.PA_BRIDGE_URL,token=process.env.PA_BRIDGE_TOKEN;
  if(!url||!token)fail('explicit_endpoint_and_private_token_required');
  let body;
  if(command==='import-result'){const files=await readPackDirectory(args[0]);verifyResultPack(files);body={action:'import',files:Object.fromEntries(Object.entries(files).map(([p,b])=>[p,b.toString('utf8')]))};}
  else if(command==='prepare')body={action:'prepare',workspace_id:args[0]==='personal'?null:args[0]};
  else if(command==='ack')body={action:'ack',receipts:parseStrict(await fs.readFile(args[0])).receipts};
  else fail('usage: verify-result PACK | result-transport PACK NEW_JSON | verify-candidate PACK_OR_JSON CONFIG | unpack-candidate JSON NEW_DIR CONFIG | import-result PACK | prepare WORKSPACE | ack RECEIPTS');
  const r=await fetch(new URL('/api/knowledge-brain',url),{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},body:JSON.stringify(body)});const data=await r.json();if(!r.ok)fail(data.error);console.log(JSON.stringify(data));
 }
}catch(e){console.error(JSON.stringify({status:'blocked',error:e.code||e.message}));process.exitCode=1;}

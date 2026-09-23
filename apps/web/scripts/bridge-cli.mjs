#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseStrict, canonicalize, fail } from '../app/api/lib/bridge/json.js';
import { validate } from '../app/api/lib/bridge/contracts.js';
import { verifySourcePack } from '../app/api/lib/bridge/pack.js';
import { readPackDirectory, writePackDirectory } from '../app/api/lib/bridge/files.js';
const [command, ...args] = process.argv.slice(2);
const option = name => { const i = args.indexOf('--'+name); return i < 0 ? undefined : args[i+1]; };
async function readJson(file) {
  if (!file) fail('invalid_schema');
  const stat=await fs.lstat(file); if (!stat.isFile() || stat.size>2*1024*1024) fail('input_limit');
  return parseStrict(await fs.readFile(file));
}
async function api(body, query = '') {
  const token=process.env.PA_BRIDGE_TOKEN;
  if (!token) fail('not_configured', 'Set PA_BRIDGE_TOKEN to a private integration credential, never the public inbox token.');
  const base=new URL(process.env.PA_BRIDGE_URL || 'http://127.0.0.1:3000');
  if (base.protocol!=='https:' && !['localhost','127.0.0.1','[::1]'].includes(base.hostname)) fail('policy_blocked');
  const res=await fetch(new URL('/api/knowledge-bridge'+query,base), { method:body?'POST':'GET', headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:body?canonicalize(body):undefined,redirect:'error',signal:AbortSignal.timeout(30000) });
  const chunks=[]; let count=0;
  for await (const chunk of res.body) { count+=chunk.length; if(count>4*1024*1024) fail('input_limit');chunks.push(chunk); }
  const result=parseStrict(Buffer.concat(chunks));
  if(!res.ok) fail(result.error || 'bridge_unavailable',result.recovery);
  return result;
}
try {
  if (command==='verify' || command==='rights-validate') {
    const config=await readJson(option('config'));
    validate('RightsPolicy',config.rights);validate('ProcessingGrant',config.grant);
    if(command==='rights-validate') console.log(canonicalize({status:'valid_configuration',external_processing:config.rights.external_processing,authorization:'checked_again_at_export'}));
    else {
      const scope={user_id:option('owner'),workspace_id:option('workspace')==='personal'?null:option('workspace')};
      const result=verifySourcePack(await readPackDirectory(args[0]),{trustedConfig:config,scope,purpose:option('purpose'),recipient:option('recipient')});
      console.log(canonicalize(result));
    }
  } else if (command==='preview' || command==='export') {
    const result=await api({action:command,id:option('id'),version_id:option('version')||null,grant_id:option('grant'),purpose:option('purpose'),recipient:option('recipient')});
    if(command==='preview') console.log(canonicalize(result));
    else {
      const config=await readJson(option('config'));
      verifySourcePack(result.files,{trustedConfig:config,scope:{user_id:option('owner'),workspace_id:option('workspace')==='personal'?null:option('workspace')},purpose:option('purpose'),recipient:option('recipient')});
      const dest=option('out');if(!dest)fail('invalid_schema');
      await writePackDirectory(dest,result.files);
      // Local receipt records which immutable content left PA. No snapshot text in logs.
      await fs.appendFile(path.join(path.dirname(dest),'pa-export-ledger.jsonl'),canonicalize({pack_id:result.manifest.pack_id,payload_digest:result.manifest.payload_digest,grant_id:result.manifest.export_policy_ref,created_at:result.manifest.created_at,destination:path.basename(dest)})+'\n',{mode:0o600});
      console.log(canonicalize({status:'exported',payload_digest:result.manifest.payload_digest}));
    }
  } else if(command==='control') console.log(canonicalize(await api({...(await readJson(args[0])),action:'control'})));
  else if(command==='link') console.log(canonicalize(await api({action:'link',id:option('id'),content_item_id:option('canonical')})));
  else if(command==='snapshot' || command==='status') console.log(canonicalize(await api({action:command,id:option('id')})));
  else if(command==='outbox') {
    const q=new URLSearchParams({action:'outbox',after:option('after')||'0'});if(option('workspace') && option('workspace')!=='personal')q.set('workspace',option('workspace'));
    const result=await api(null,'?'+q);
    for(const e of result.events)validate('FeedbackEnvelope',e);
    await fs.writeFile(option('out'),canonicalize(result)+'\n',{flag:'wx',mode:0o600});
    console.log(canonicalize({events:result.events.length,next_cursor:result.next_cursor,history_completeness:result.history_completeness}));
  } else fail('invalid_command','Use rights-validate, verify, preview, export, snapshot, status, control or outbox. See HANDOFF.md.');
} catch(error) {
  console.error(canonicalize({status:'blocked',error:error.code||'operation_failed',recovery:error.recovery||'Check command arguments, configuration, and local filesystem.'}));process.exitCode=1;
}

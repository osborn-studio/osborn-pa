// Authorized synthetic S3.4 walkthrough: unchanged Next routes → real PostgREST/PG,
// separate original Brain store → real Reader file imports/exports and receipts.
// Auth alone is a local signed-session adapter; no business API is mocked.
import fs from 'node:fs/promises';
import {createServer,request as httpRequest} from 'node:http';
import {createHmac,randomBytes,randomUUID} from 'node:crypto';
import {spawn,execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {resolve,dirname,basename,join} from 'node:path';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {readPackDirectory,writePackDirectory} from '../../app/api/lib/bridge/files.js';
import {verifyCandidatePack} from '../../app/api/lib/bridge/candidate-pack.js';
import {realMigrationSteps,recordVersion,PSQL_VARIABLES} from './local-schema.mjs';
const require=createRequire(import.meta.url),app=resolve(dirname(fileURLToPath(import.meta.url)),'../..'),repo=resolve(app,'../..');
const [postgrest,brainRoot,authorizationPath]=process.argv.slice(2);
assert(postgrest&&brainRoot&&authorizationPath,'usage: ABS_POSTGREST ABS_BRAIN ABS_AUTHORIZATION_JSON');
const authorization=JSON.parse(await fs.readFile(authorizationPath));
assert.deepEqual(authorization.purposes,['local_brain_processing','pa_reader_display','alpha_research_import']);
assert.equal(authorization.external_processing,'deny');
assert.deepEqual(authorization.recipients,['brain-local','pa-reader','alpha-local']);
const root=await fs.mkdtemp('/tmp/pa-s34-');
const webRoot=await fs.mkdtemp(resolve(repo,'../.pa-s34-web-'));
console.log('WORKDIR '+root);
const pg='/opt/homebrew/opt/postgresql@17/bin',socket=join(root,'socket'),uid=randomUUID();let saved,source;
const scope={user_id:uid,workspace_id:null},commit=execFileSync('git',['rev-parse','HEAD'],{cwd:repo,encoding:'utf8'}).trim(),brainCommit=execFileSync('git',['rev-parse','HEAD'],{cwd:brainRoot,encoding:'utf8'}).trim();
// PA_WALKTHROUGH_ARTICLE (optional JSON {title, raw}) replaces the synthetic sample with an already-authorized public text.
const article=process.env.PA_WALKTHROUGH_ARTICLE?JSON.parse(await fs.readFile(process.env.PA_WALKTHROUGH_ARTICLE,'utf8')):null;
if(article)assert(typeof article.title==='string'&&typeof article.raw==='string'&&article.title&&article.raw,'PA_WALKTHROUGH_ARTICLE needs title and raw');
let title=article?article.title:'S3.4 authorized synthetic engineering sample';
const raw=article?(article.raw.endsWith('\n')?article.raw:article.raw+'\n'):'Explicit file delivery preserves the original event identifier.\nA durable consumer receipt confirms storage before the producer marks delivery.\nThis synthetic example contains no private article or investment claim.\n';
const lit=s=>"'"+String(s).replaceAll("'","''")+"'";
const sql=s=>execFileSync(join(pg,'psql'),['-h',socket,'-p','55441','-U','pa_s34_owner','-d','postgres','-X','-qAt','-v','ON_ERROR_STOP=1',...PSQL_VARIABLES],{input:s,encoding:'utf8'});
const processes=[],logs={},checks=[];let gateway,browser,pgStarted=false;
const safeEnv=Object.fromEntries(['PATH','HOME','TMPDIR'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
function launch(name,bin,args,options={}){const p=spawn(bin,args,{...options,env:{...safeEnv,...options.env},stdio:['ignore','pipe','pipe']});processes.push(p);logs[name]='';p.stdout.on('data',b=>logs[name]+=b);p.stderr.on('data',b=>logs[name]+=b);return p;}
async function port(){const s=createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function ready(url,p){for(let i=0;i<240;i++){if(p?.exitCode!==null&&p?.exitCode!==undefined)throw Error('service exited '+p.exitCode);try{const r=await fetch(url);if(r.status<500)return;}catch{}await new Promise(r=>setTimeout(r,250));}throw Error('startup timeout '+url);}
try{
 await fs.mkdir(socket,{mode:0o700});
 // UTF-8 cluster: the knowledge migrations use Unicode literals that SQL_ASCII (--no-locale) cannot hold.
 execFileSync(join(pg,'initdb'),['-D',join(root,'pg'),'-U','pa_s34_owner','-A','trust','-E','UTF8','--locale=C'],{stdio:'ignore'});
 execFileSync(join(pg,'pg_ctl'),['-D',join(root,'pg'),'-l',join(root,'postgres.log'),'-o',`-k ${socket} -h '' -p 55441`,'start'],{stdio:'ignore'});pgStarted=true;
 // Real schema: pre-migration base tables, legacy DDL history, then every supabase/migrations file in order,
 // exactly as the remote got it. The harness no longer carries a hand-written minimal schema.
 const steps=await realMigrationSteps(repo);for(const step of steps){sql(step.sql);if(step.version)sql(recordVersion(step.version));}
 sql(`create role pa_s34_auth login noinherit; grant anon,authenticated,service_role to pa_s34_auth;`);
 checks.push(`real migration chain applied on a bare cluster: ${steps.length} steps, ${steps.filter(s=>s.version).length} supabase versions recorded`);
 // Ops order on the remote: the account row exists after the first canonical capture, the legacy write fence is
 // activated per user, and only then do captures bridge. The harness performs the two ops steps in SQL.
 sql(`insert into auth.users(id,email) values('${uid}','s34-synthetic@example.test');
 insert into public.knowledge_capture_account(user_id,capture_epoch) values('${uid}',1);
 select public.activate_knowledge_legacy_write_fence('${uid}',1);`);
 const secret=randomBytes(40).toString('hex'),exp=Math.floor(Date.now()/1000)+7200;
 const jwt=payload=>{const s=[{alg:'HS256',typ:'JWT'},payload].map(v=>Buffer.from(JSON.stringify(v)).toString('base64url')).join('.');return s+'.'+createHmac('sha256',secret).update(s).digest('base64url');};
 const serviceKey=jwt({role:'service_role',exp}),anonKey=jwt({role:'anon',exp}),userToken=jwt({role:'authenticated',sub:uid,exp,aud:'authenticated'});
 const restPort=await port(),restURL=`http://127.0.0.1:${restPort}`;
 const rest=launch('postgrest',postgrest,[],{env:{PGRST_DB_URI:`postgresql://pa_s34_auth@/postgres?host=${socket}&port=55441`,PGRST_DB_SCHEMAS:'public',PGRST_DB_ANON_ROLE:'anon',PGRST_JWT_SECRET:secret,PGRST_SERVER_HOST:'127.0.0.1',PGRST_SERVER_PORT:String(restPort)}});await ready(restURL,rest);
 const user={id:uid,aud:'authenticated',role:'authenticated',email:'s34-synthetic@example.test',app_metadata:{},user_metadata:{}};
 gateway=createServer((req,res)=>{
  if(req.url==='/auth/v1/user'){
   const tok=(req.headers.authorization||'').replace(/^Bearer /,'');
   // Only our exact signed, unexpired ephemeral session is accepted.
   res.setHeader('Content-Type','application/json');if(tok!==userToken||Date.now()/1000>=exp){res.writeHead(401);return res.end('{"error":"unauthorized"}');}return res.end(JSON.stringify(user));
  }
  if(!req.url.startsWith('/rest/v1/')){res.writeHead(404);return res.end('{}');}
  const upstream=httpRequest(restURL+req.url.slice('/rest/v1'.length),{method:req.method,headers:req.headers},r=>{res.writeHead(r.statusCode,r.headers);r.pipe(res);});upstream.on('error',()=>{res.writeHead(502);res.end();});req.pipe(upstream);
 });await new Promise(r=>gateway.listen(0,'127.0.0.1',r));const gatewayURL=`http://127.0.0.1:${gateway.address().port}`;
 await fs.cp(app,webRoot,{recursive:true,filter:p=>!['node_modules','.next','.git'].includes(basename(p))&&!basename(p).startsWith('.env')});await fs.symlink(join(repo,'node_modules'),join(webRoot,'node_modules'));
 const nextPort=await port(),base=`http://127.0.0.1:${nextPort}`,integration=randomBytes(32).toString('hex');
 const next=launch('next',process.execPath,[require.resolve('next/dist/bin/next'),'dev','--webpack','--hostname','127.0.0.1','--port',String(nextPort)],{cwd:webRoot,env:{NEXT_TELEMETRY_DISABLED:'1',SUPABASE_URL:gatewayURL,SUPABASE_SERVICE_ROLE_KEY:serviceKey,NEXT_PUBLIC_SUPABASE_URL:gatewayURL,NEXT_PUBLIC_SUPABASE_ANON_KEY:anonKey,NEXT_PUBLIC_INBOX_TOKEN:'',INTEGRATION_TOKEN:integration,OWNER_USER_ID:uid,KNOWLEDGE_CAPTURE_V2:'allowlist',KNOWLEDGE_CAPTURE_ALLOWLIST:uid,NODE_ENV:'development',MULTI_TENANT_READS:'on',PA_BRIDGE_ENABLED:'on',PA_READER_BRIDGE_ENABLED:'on',PA_READER_BRIDGE_DEPLOYMENT:'local_conformance',NEXT_PUBLIC_PA_BRIDGE_ENABLED:'on',NEXT_PUBLIC_PA_READER_BRIDGE_ENABLED:'on',PA_BRIDGE_PRODUCER_COMMIT:commit,PA_READER_PUBLIC_ORIGIN:base,PA_BRIDGE_BUILD_CLEAN:'false'}});await ready(base+'/favicon.ico',next);
 const post=async(endpoint,body)=>{const r=await fetch(base+endpoint,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${integration}`},body:JSON.stringify(body)});const data=await r.json();assert.equal(r.status,200,JSON.stringify(data));return data;};
 // Real canonical ingest through the unchanged capture-v2 route (knowledge_capture RPC creates saved_urls + content_item under the fence).
 const captured=await (async()=>{const r=await fetch(base+'/api/knowledge-save',{method:'POST',headers:{'Content-Type':'application/json','X-PA-Capture-Protocol':'capture-v2','X-PA-Expected-Principal':uid,Authorization:`Bearer ${integration}`,Origin:base},
  body:JSON.stringify({type:'text',content:raw,channel:'manual',capture:{contract_version:2,client_event_uuid:randomUUID(),capture_epoch:1,captured_at:new Date().toISOString(),capture_timezone:'UTC',intent:'manual',supplied_body:{format:'text',text:raw,coverage:'full_page'}}})});
  const data=await r.json();assert.equal(r.status,200,JSON.stringify(data));return data;})();
 assert.ok(captured.canonical?.content_item_id,'canonical capture must return a content item');
 saved=sql(`select saved_url_id from public.content_item where id='${captured.canonical.content_item_id}' and user_id='${uid}'`).trim();assert.match(saved,/^[0-9a-f-]{36}$/,'content item must map to a saved_urls row');
 const canonicalId=sql(`select canonical_id from public.content_item where id='${captured.canonical.content_item_id}'`).trim();
 // capture-v2 carries no title: the canonical path derives it from the body (content_item.title_norm) and the Reader shows that one.
 title=sql(`select title from public.saved_urls where id='${saved}'`).trim();assert(title,'captured row must carry a derived title');
 // Bridge registration exactly as canonical-store.js does it with the service role after a save.
 sql(`select public.pa_bridge_capture('${uid}','${saved}','${canonicalId}',${lit(title)},null,'manual','knowledge',null,true);`);
 source=sql(`select source_id from public.pa_source_version where user_id='${uid}' and content_item_id='${captured.canonical.content_item_id}'`).trim();assert.match(source,/^[0-9a-f-]{36}$/,'bridge capture must register a source version');
 checks.push('real canonical capture (capture-v2 route → knowledge_capture) under an activated legacy write fence, then bridge registration');
 // Initial trusted authorization provisioning, not a rights-change/revocation event.
 const now=new Date().toISOString(),until=new Date(Date.now()+7*86400000).toISOString();
 const rights={policy_id:randomUUID(),version:'1.0',owner_scope:scope,classification:'public',external_processing:'deny',allowed_processors:[],redistribution:'allowed',basis_ref:'codex-task:user-explicit-s34-authorization-2026-09-22',approved_by:uid,approved_at:now,valid_until:until};
 const configs=authorization.purposes.map((purpose,i)=>({rights,grant:{grant_id:randomUUID(),scope,input_selector:{source_ids:[source],domains:[]},purpose,recipient_system:authorization.recipients[i],valid_until:until,basis_ref:rights.basis_ref,confirmed_by:uid,confirmed_at:now}}));
 for(const c of configs)sql(`insert into pa_bridge_grant values('${uid}','${c.grant.grant_id}','${source}',${lit(JSON.stringify(c.rights))}::jsonb,${lit(JSON.stringify(c.grant))}::jsonb);`);
 await fs.writeFile(join(root,'authorization.json'),JSON.stringify({...authorization,scope,source_id:source,configs},null,2));
 await fs.writeFile(join(root,'brain-input.json'),JSON.stringify({scope,configs,brainCommit}));
 const sourcePack=await post('/api/knowledge-bridge',{action:'export',id:saved,grant_id:configs[0].grant.grant_id,purpose:'local_brain_processing',recipient:'brain-local'});
 await writePackDirectory(join(root,'source-pack'),sourcePack.files);
 // Fail closed at the boundary: the bridge must export the article body, not the canonical-capture placeholder
 // (saved_urls.content is 'Unverified capture; extraction pending.' until the body reaches the legacy row).
 {const exported=Buffer.from(sourcePack.files['snapshots/raw.txt']||'','utf8').toString('utf8');
  assert(exported.replace(/\s+/g,' ').includes(raw.replace(/\s+/g,' ').slice(0,40)),'BRIDGE_EXPORTS_PLACEHOLDER_BODY: bridge export carries '+JSON.stringify(exported.slice(0,80))+' instead of the captured body; canonical capture (capture-v2) stores the body in knowledge_content_revision but pa_bridge_export_snapshot reads saved_urls.content');}

 const brain=action=>execFileSync('bun',['--no-env-file',join(app,'scripts/bridge/walkthrough-brain.mjs'),brainRoot,root,action],{env:safeEnv,encoding:'utf8'});
 logs.brain=brain('result');checks.push('actual PA source export → unchanged Brain baseline generation and accepted revision');
 const resultFiles=await readPackDirectory(join(root,'result-pack'));await fs.writeFile(join(root,'result-transport.json'),JSON.stringify({files:Object.fromEntries(Object.entries(resultFiles).map(([p,b])=>[p,b.toString('utf8')]))}));
 browser=await chromium.launch({headless:true});const context=await browser.newContext({serviceWorkers:'block'});
 const session={access_token:userToken,refresh_token:'isolated-no-refresh',expires_at:exp,expires_in:7200,token_type:'bearer',user};
 await context.addCookies([{name:'sb-127-auth-token',value:'base64-'+Buffer.from(JSON.stringify(session)).toString('base64url'),url:base}]);
 const errors=[],requests=[],blocked=[];
 await context.route('**/*',route=>{const url=new URL(route.request().url());if(url.origin!==base&&url.origin!==gatewayURL){blocked.push(url.origin);return route.abort();}return route.continue();});
 const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));page.on('response',r=>{if(new URL(r.url()).pathname.startsWith('/api/'))requests.push({path:new URL(r.url()).pathname,status:r.status(),method:r.request().method()});});
 await page.goto(base+'/knowledge',{waitUntil:'domcontentloaded',timeout:60000});await page.getByRole('heading',{name:title,exact:true}).waitFor({timeout:60000});
 const row=page.getByRole('heading',{name:title,exact:true}).locator('..');
 // Record one real behavior mutation through the existing Reader button.
 const behaviorResponse=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/knowledge-read'&&r.request().method()==='PATCH');await row.getByRole('button').first().click();const behavior=await (await behaviorResponse).json();assert.equal(behavior.event.event_type,'knowledge.read');
 await page.getByRole('heading',{name:title,exact:true}).click();await page.getByText('显式文件同步',{exact:true}).click();
 const importResponse=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/knowledge-brain'&&r.request().method()==='POST');await page.getByLabel('导入 Brain 成果',{exact:true}).setInputFiles(join(root,'result-transport.json'));const imported=await (await importResponse).json();assert.equal(imported.status,'accepted',JSON.stringify(imported));
 await page.getByText('首次修订',{exact:true}).waitFor();await page.getByRole('button',{name:/查看出处/}).first().click();const quote=page.locator('blockquote').first();await quote.waitFor();const quoteText=(await quote.innerText()).trim();const squash=t=>t.replace(/\s+/g,' ').trim();assert(squash(raw).includes(squash(quoteText).slice(0,40)),'citation quote must be a verbatim passage of the article: '+JSON.stringify(quoteText.slice(0,120)));
 await page.screenshot({path:join(root,'reader-result-citation.png'),fullPage:true});checks.push('actual Reader imported authorized baseline and resolved citation via authenticated PA route');
 await page.getByText('记录阅读价值',{exact:true}).click();await page.getByLabel('价值判断',{exact:true}).selectOption('changed_view');await page.getByLabel('反馈理由',{exact:true}).fill('Synthetic walkthrough: durable receipts distinguish export from confirmed delivery.');
 const valueResponse=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/knowledge-brain'&&r.request().method()==='POST');await page.getByRole('button',{name:'保存价值反馈',exact:true}).click();const value=await (await valueResponse).json();assert.equal(value.event.event_type,'reading.value.changed_view');
 const dlPromise=page.waitForEvent('download');await page.getByRole('button',{name:'导出待送反馈',exact:true}).click();await (await dlPromise).saveAs(join(root,'feedback-transfer.json'));
 const transfer=JSON.parse(await fs.readFile(join(root,'feedback-transfer.json')));assert.equal(transfer.events.length,2);assert.equal(transfer.blocked.length,0);
 logs.brain+=brain('feedback');logs.brain+=brain('replay');
 const ackResponse=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/knowledge-brain'&&r.request().method()==='POST');await page.getByLabel('导入 Brain 回执',{exact:true}).setInputFiles(join(root,'receipts.json'));assert.equal((await (await ackResponse).json()).status,'accepted');
 await page.getByRole('button',{name:'查看送达状态',exact:true}).click();await page.getByText('"delivered_count": 2',{exact:false}).waitFor();checks.push('behavior + value through real SQL outbox → durable Brain receipts → PA acknowledgement; restart replay is duplicate');
 await page.getByText('进入投研',{exact:true}).click();await page.getByLabel('候选理由',{exact:true}).fill('Authorized synthetic Alpha import acceptance only; no real investment thesis.');await page.getByLabel('导出许可',{exact:true}).selectOption(configs[2].grant.grant_id);await page.getByRole('checkbox',{name:/允许把上面填写/}).check();
 const candidateDownload=page.waitForEvent('download');await page.getByRole('button',{name:'导出投研候选',exact:true}).click();await (await candidateDownload).saveAs(join(root,'research-candidate-pack.json'));
 const candidate=JSON.parse(await fs.readFile(join(root,'research-candidate-pack.json')));const verified=verifyCandidatePack(candidate.files,{trustedConfig:configs[2],scope});assert.equal(verified.status,'accepted');assert.deepEqual(verified.candidate.entity_candidates,[]);assert.equal(verified.candidate.wiki_revision_refs.length,1);
 await writePackDirectory(join(root,'candidate-pack'),candidate.files);await fs.writeFile(join(root,'alpha-trusted-config.json'),JSON.stringify(configs[2],null,2));
 await page.screenshot({path:join(root,'reader-delivered-exported.png'),fullPage:true});checks.push('actual Reader explicit confirmation → baseline candidate with source snapshot/Wiki link → standalone Alpha verification');
 await page.reload();await page.getByText('首次修订',{exact:true}).waitFor();checks.push('Reader reload restores real persisted result');
 const eventRows=JSON.parse(sql(`select json_agg(envelope order by producer_sequence) from pa_bridge_outbox where user_id='${uid}'`));assert.equal(eventRows.length,2);assert.equal(JSON.parse(sql(`select pa_reader_delivery_state('${uid}',null)`)).cursor,2);assert.deepEqual(errors,[]);
 assert(requests.filter(r=>r.path==='/api/knowledge/workspaces').length<15,'workspace callback must not cause a refresh loop');
 assert(blocked.every(origin=>['https://fonts.googleapis.com','https://api.fontshare.com','https://fonts.gstatic.com'].includes(origin)),'unexpected browser egress');
 await fs.writeFile(join(root,'walkthrough.json'),JSON.stringify({status:'passed',method:'Real Next Reader/API + PostgREST + PostgreSQL + unchanged Brain; isolated signed-session auth adapter',versions:{postgrest:execFileSync(postgrest,['--version'],{encoding:'utf8'}).trim(),postgres:sql('select version()').trim()},authorization:'explicit user instruction; agent-mediated execution',commit,brainCommit,scope,saved_id:saved,source_id:source,checks,behavior_event_id:behavior.event.event_id,value_event_id:value.event.event_id,candidate_payload_digest:verified.manifest.payload_digest,requests,pageErrors:errors,blockedExternalOrigins:blocked,external_processing:'deny',model_generation:'offline-quoted-extract; no model provider configured; not an OS-level egress audit',auth_coverage:'isolated signed session only; not production identity or full tenant-isolation acceptance',retention:'temporary synthetic stores retained for debugging; no tokens persisted in artifacts; web copy removed at exit',production:false},null,2));
 console.log(JSON.stringify({status:'passed',checks,root}));
}catch(e){await fs.writeFile(join(root,'failure.txt'),e.stack||String(e));console.error(e);process.exitCode=1;
}finally{
 await browser?.close();for(const p of processes.toReversed()){p.kill('SIGTERM');await new Promise(r=>p.exitCode!==null?r():p.once('exit',r));}
 if(gateway)await new Promise(r=>gateway.close(r));
 if(pgStarted)execFileSync(join(pg,'pg_ctl'),['-D',join(root,'pg'),'stop','-m','fast'],{stdio:'ignore'});
 await fs.rm(webRoot,{recursive:true,force:true});
 for(const [name,log] of Object.entries(logs))await fs.writeFile(join(root,name+'.log'),log);
}

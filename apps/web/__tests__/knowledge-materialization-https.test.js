import {it,expect} from 'vitest';
import {createServer} from 'node:https';
import {execFileSync,spawn} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {createMaterializationHandler} from '../app/api/lib/knowledge/materialization-http.js';

it('uses the actual Python scoped client against a trusted local HTTPS route',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'pa-materializer-https-'));
 let server;
 try {
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',join(dir,'key.pem'),'-out',join(dir,'cert.pem'),'-days','1','-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1'],{stdio:'ignore'});
  const token=randomBytes(32).toString('base64url'),user='11111111-1111-4111-8111-111111111111',device='22222222-2222-4222-8222-222222222222',item='33333333-3333-4333-8333-333333333333';
  const at=Math.floor(Date.now()/1000),calls=[];
  const env={PA_MATERIALIZER_ENABLED:'owner',OWNER_USER_ID:user,PA_MATERIALIZER_DEVICE_ID:device,PA_MATERIALIZER_EPOCH:'1',PA_MATERIALIZER_TOKEN_SHA256:createHash('sha256').update(token).digest('hex'),PA_MATERIALIZER_NOT_BEFORE:String(at-1),PA_MATERIALIZER_EXPIRES_AT:String(at+60)};
  const handler=createMaterializationHandler({env:()=>env,rpc:async(name,params)=>{calls.push({name,params});return {data:params.p_operation==='list'?[item]:{synthetic:true},error:null};}});
  server=createServer({key:readFileSync(join(dir,'key.pem')),cert:readFileSync(join(dir,'cert.pem'))},async(req,res)=>{
   const chunks=[];for await(const chunk of req)chunks.push(chunk);
   const request=new Request('https://localhost'+req.url,{method:req.method,headers:req.headers,body:Buffer.concat(chunks)});
   const response=await handler(request);res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const code=`import importlib.util,json,os,sys
s=importlib.util.spec_from_file_location('m','scripts/knowledge-materialize.py')
m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
c=json.load(sys.stdin)
rpc=m.rpc_client(c['origin'],c['token'],scoped=True)
base={'p_user':c['user'],'p_epoch':1}
assert rpc('knowledge_materialization_list',{**base,'p_after':None,'p_limit':25})==[c['item']]
assert rpc('knowledge_materialization_snapshot',{**base,'p_item':c['item']})=={'synthetic':True}
assert rpc('knowledge_materialization_ack',{**base,'p_item':c['item'],'p_device':c['device'],'p_snapshot_token':'a'*64,'p_document_hash':'b'*64})=={'synthetic':True}
try:
 rpc('knowledge_materialization_list',{**base,'p_user':c['device'],'p_after':None,'p_limit':25})
 raise AssertionError('wrong owner allowed')
except m.MaterializationError as e:
 assert str(e)=='MATERIALIZATION_RPC_FAILED'
`;
  const result=await new Promise((resolve,reject)=>{
   const child=spawn('python3',['-c',code],{env:{...process.env,SSL_CERT_FILE:join(dir,'cert.pem')},stdio:['pipe','ignore','pipe']});let stderr='';
   const timer=setTimeout(()=>{child.kill();reject(new Error('HTTPS fixture timeout'));},15000);
   child.stderr.on('data',data=>{stderr+=data;});child.on('error',error=>{clearTimeout(timer);reject(error);});child.on('close',status=>{clearTimeout(timer);resolve({status,stderr});});
   child.stdin.end(JSON.stringify({origin:`https://127.0.0.1:${server.address().port}`,token,user,device,item}));
  });
  expect(result.status,result.stderr).toBe(0);expect(calls.map(c=>c.name)).toEqual(Array(3).fill('knowledge_materialization_device_access'));expect(calls.map(c=>c.params.p_operation)).toEqual(['list','snapshot','ack']);
  expect(calls.every(c=>c.params.p_params.p_user===user)).toBe(true);expect(calls[2].params.p_params.p_device).toBe(device);
 } finally {if(server)await new Promise(resolve=>server.close(resolve));rmSync(dir,{recursive:true,force:true});}
},20000);

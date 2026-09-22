// Exercise actual PostgreSQL JSONB persistence, not JSON.parse/stringify alone.
// The supplied psql points only at test-postgres.sh's new disposable Unix-socket DB.
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {fixture} from './reader-test-fixture.mjs';
import {projectResult} from '../../app/api/lib/bridge/reader.js';
const [psql,socket]=process.argv.slice(2);
assert(socket.startsWith('/tmp/pa-s1-pg.') && socket.endsWith('/socket'));
const f=await fixture();
const literal=v=>"'"+JSON.stringify(v).replaceAll("'","''")+"'::jsonb";
const sql=`begin;
insert into pa_brain_result(user_id,revision_id,payload_digest,pack,generated_at) values
('${f.options.userId}','${f.pack.result.revision_id}','${f.pack.manifest.payload_digest}',${literal(f.pack)},'2026-09-22');
create temporary table test_reader_config(config jsonb);
insert into test_reader_config values (${literal(f.context.configs)});
select jsonb_build_object('results',(select jsonb_agg(pack || jsonb_build_object('stored_payload_digest',payload_digest)) from pa_brain_result where user_id='${f.options.userId}'),'configs',(select config from test_reader_config),'sources',${literal(f.context.sources)});
rollback;`;
const output=execFileSync(psql,['-h',socket,'-p','55439','-d','postgres','-X','-qAt','-v','ON_ERROR_STOP=1'],{input:sql,encoding:'utf8'});
const context=JSON.parse(output.trim());
assert.equal(projectResult(context,f.options).status,'current');
context.configs=[];assert.equal(projectResult(context,f.options).status,'policy_blocked');
console.log(JSON.stringify({status:'passed',check:'real JSONB result cache and trusted config roundtrip; grant removal hides body',test_only:true}));

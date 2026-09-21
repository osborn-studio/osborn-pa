import {readdirSync} from 'node:fs';
import assert from 'node:assert/strict';
const files=readdirSync(new URL('../supabase/migrations/',import.meta.url)).filter(n=>n.endsWith('.sql'));
const versions=new Map();
for(const name of files){
 const match=/^(\d{12,14})_.+\.sql$/.exec(name);assert.ok(match,`Invalid migration filename: ${name}`);
 const prior=versions.get(match[1]);assert.ok(!prior,`Duplicate migration version: ${prior} and ${name}`);versions.set(match[1],name);
}
console.log(`Migration versions unique: ${versions.size}`);

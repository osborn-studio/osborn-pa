// Brings up the local stand-in of the product's cloud half and keeps it alive until SIGTERM:
//   a disposable database built from the repo's real migration chain (127.0.0.1:55439, the port the
//   repo's own harnesses pin), seeded with the repo's two synthetic users (A = admin with every feature,
//   B = ordinary), PostgREST on it and the repo's synthetic GoTrue (trust-boundary/lib/supabase-local.mjs).
// Writes the run's connection facts to $VERIFY_ROOT/run/stack.json (mode 0600). Nothing leaves loopback.
import { writeFileSync, chmodSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const repo = process.env.VERIFY_REPO;
const out = process.env.VERIFY_STACK_FILE;
const lib = name => import(pathToFileURL(resolve(repo, 'apps/web/scripts/trust-boundary/lib', name)).href);
const { createDatabase } = await lib('pg.mjs');
const { seedUsers } = await lib('fixtures.mjs');
const { startLocalSupabase } = await lib('supabase-local.mjs');

const db = await createDatabase(repo);
const { A, B } = seedUsers(db);
const supabase = await startLocalSupabase({
  database: db.name,
  users: new Map([[A.email, { id: A.id, password: A.password }], [B.email, { id: B.id, password: B.password }]]),
});
const pick = u => ({ id: u.id, email: u.email, password: u.password, goalTitle: u.goalTitle, taskTitle: u.taskTitle, eventTitle: u.eventTitle,
  journal: u.journal, title: u.title, url: u.url, token: u.token, workspaceName: u.workspaceName });
writeFileSync(out, JSON.stringify({ database: db.name, url: supabase.url, anonKey: supabase.anonKey, serviceKey: supabase.serviceKey, A: pick(A), B: pick(B) }), { mode: 0o600 });
chmodSync(out, 0o600);
console.log(`stack ready: database ${db.name}, supabase stand-in ${supabase.url}`);
const stop = async () => { try { await supabase.stop(); } catch {} try { db.drop(); } catch {} process.exit(0); };
process.on('SIGTERM', stop); process.on('SIGINT', stop);
setInterval(() => {}, 1 << 30);

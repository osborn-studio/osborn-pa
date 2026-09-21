#!/usr/bin/env node
// Retired unconditionally. Do not load environment files or construct clients.
console.log(JSON.stringify({ ok: false, state: 'retired', code: 'DIGEST_BATCH_RETIRED', migration_complete: false }));
process.exitCode = 2;

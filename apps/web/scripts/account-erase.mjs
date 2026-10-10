#!/usr/bin/env node
// Operator entrypoint for P6-a account deletion (runbook: docs/operations/2026-10-12-account-deletion.md).
//   node apps/web/scripts/account-erase.mjs --user <uuid> [--begin --actor <admin uuid>]
// Needs SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY and the BRAIN_READING_LEDGER_* variables in the
// environment (never printed). Resumable: rerun the same command after any stop.
import { createClient } from '@supabase/supabase-js';
import { deletionLedger } from '../app/api/lib/brain-reading/ledger.js';
import { runAccountErase, AccountEraseStop } from '../app/api/lib/account-erase/orchestrator.js';

const args = process.argv.slice(2);
const value = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const user = value('--user'), actor = value('--actor');
if (!user || (args.includes('--begin') && !actor)) {
  console.error('usage: account-erase.mjs --user <uuid> [--begin --actor <admin uuid>]'); process.exit(2);
}
const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) { console.error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required'); process.exit(2); }
const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const rpc = async (fn, params) => {
  const { data, error } = await db.rpc(fn, params);
  if (error) throw new AccountEraseStop(error.message || 'RPC_FAILED');
  return data;
};
try {
  if (args.includes('--begin')) {
    const begun = await rpc('account_erase_begin', { p_user: user, p_actor: actor });
    if (!begun?.ok) throw new AccountEraseStop(begun?.code || 'BEGIN_FAILED', begun);
    console.log(JSON.stringify({ step: begun.step, existing: begun.existing }));
  }
  const status = await runAccountErase({ rpc, ledger: deletionLedger(process.env), user, log: event => console.log(JSON.stringify(event)) });
  console.log(JSON.stringify({ step: status.step, ledger_epoch: status.ledger_epoch }));
} catch (error) {
  console.error(JSON.stringify({ stopped: error.code || error.message, step: error.status?.step ?? null }));
  process.exit(1);
}

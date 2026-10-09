// Synthetic browser fixtures run the real components without a Supabase session. Since P0-f
// (design §3.7 / I10) every local cache and the outbox live in the signed-in user's namespace, so a
// fixture that exercises them must declare the account it stands for. `ensureScope()` keeps an
// explicitly set scope when no auth client is configured (no NEXT_PUBLIC_SUPABASE_URL in the bundle).
import { resolve } from 'node:path';

export const SYNTHETIC_SCOPE_USER = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';

/** JavaScript to prepend to a fixture bundle's entry: sets the synthetic verified scope before anything renders. */
export function fixtureScopePrelude(webRoot = resolve('apps/web'), userId = SYNTHETIC_SCOPE_USER) {
  return `import {setScope as __setFixtureScope} from ${JSON.stringify(resolve(webRoot, 'lib/local/scope.js'))};__setFixtureScope({userId:${JSON.stringify(userId)},verified:true});\n`;
}

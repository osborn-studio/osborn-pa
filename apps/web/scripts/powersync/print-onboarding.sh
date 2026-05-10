#!/bin/bash
# apps/web/scripts/powersync/print-onboarding.sh
#
# Run this in the morning to get the exact values to paste into the
# PowerSync Cloud Dashboard. Reads the encrypted POWERSYNC_DB_PASSWORD
# from Vercel and surfaces it once for copy-paste.
#
# Usage:
#   cd apps/web
#   bash scripts/powersync/print-onboarding.sh
#
# The DB password was generated and persisted on 2026-05-10 during the
# Phase E prep step. The powersync_role itself was created on the
# Supabase project pmdexudremfmsanuvnze with BYPASSRLS, LOGIN,
# REPLICATION attributes, and SELECT on all public tables.

set -euo pipefail

cd "$(dirname "$0")/../.."

if ! command -v vercel >/dev/null; then
  echo "vercel CLI not found. Install with: npm i -g vercel" >&2
  exit 1
fi

TMP=$(mktemp)
trap "rm -f $TMP" EXIT

echo "→ Pulling production env from Vercel (one moment)..."
vercel env pull "$TMP" --environment=production --yes >/dev/null 2>&1

PW=$(grep '^POWERSYNC_DB_PASSWORD=' "$TMP" | cut -d= -f2 | tr -d '"' | tr -d "'" | tr -d '\n')

if [ -z "$PW" ]; then
  echo "✗ POWERSYNC_DB_PASSWORD missing from Vercel env. Re-create with:" >&2
  echo "    cd apps/web && printf '<password>' | vercel env add POWERSYNC_DB_PASSWORD production" >&2
  exit 2
fi

HOST="db.pmdexudremfmsanuvnze.supabase.co"
DB_URL="postgresql://powersync_role:${PW}@${HOST}:5432/postgres?sslmode=require"

cat <<EOF

╭───────────────────────────────────────────────────────────────────────────╮
│              PowerSync Cloud Dashboard onboarding — 4 fields              │
╰───────────────────────────────────────────────────────────────────────────╯

1. New Instance
   ▸ Region:                Singapore (lowest latency from China mainland)
   ▸ Name (anything):       osborn-pa
   ▸ Plan:                  Free

2. Source Database → Connection
   ▸ Type:                  Postgres
   ▸ Connection URI:
${DB_URL}

   ▸ Click "Test Connection" → should report "Connected".
     (If it fails: the powersync_role exists in Supabase already; password
      is the value above. Double-check there is no trailing whitespace.)

3. Authentication → "Use Supabase Auth"
   ▸ Supabase JWT Secret:   [Grab from Supabase Dashboard →
                             Settings → API → JWT Settings → JWT Secret
                             → click "Reveal" → copy]
   ▸ JWT Algorithm:         HS256

4. Sync Rules → paste entire content of:
   apps/web/scripts/powersync/sync-rules.yaml

After Save: PowerSync provisions the replication slot (~30s) and the
Instance turns Green. Grab the Instance URL from the dashboard
(format: https://<id>.powersync.journeyapps.com) and run:

  cd apps/web
  printf 'https://<id>.powersync.journeyapps.com' | vercel env add NEXT_PUBLIC_POWERSYNC_URL production
  cd .. && vercel deploy --prod --yes

At that point PowerSync is sucking the WAL stream and your Instance row
counters in the dashboard will start matching the Supabase row counts
(269 goals, 82 events, ~N saved_urls).

NOTE: the web client today still uses Dexie (Phase A read cache). Swapping
it to @powersync/web is a separate commit — file me a note in the morning
and I'll ship apps/web/lib/local/powersync.js plus the schema + connector,
which is ~150 lines and best-tested against a live PowerSync instance.
Until that commit lands, your UI continues to read/write via the
/api/notion-* compatibility shims (Supabase canonical, Phase C).

╭───────────────────────────────────────────────────────────────────────────╮
│  Already-prepared state (you don't need to redo any of this):              │
│   ✓ powersync_role created with REPLICATION + BYPASSRLS + LOGIN            │
│   ✓ postgres role added as member of powersync_role (for SET ROLE)         │
│   ✓ Publication 'powersync' created with 6 tables                          │
│   ✓ Password stored in Vercel as POWERSYNC_DB_PASSWORD                     │
╰───────────────────────────────────────────────────────────────────────────╯

EOF

// app/api/life/_canonical-flag.js
// Phase C feature flag — flips when migration 0009-local-first-canonical.sql
// has been applied AND the Supabase tables are populated. Default OFF so
// nothing in production changes until Osborn explicitly opts in.

import { NextResponse } from "next/server";

export const CANONICAL_FLAG_ENV = "LOCAL_FIRST_CANONICAL";

export function isCanonicalEnabled() {
  return process.env[CANONICAL_FLAG_ENV] === "enabled";
}

export function canonicalDisabledResponse() {
  return NextResponse.json(
    {
      error: "canonical_disabled",
      message:
        "Local-First canonical routes are not enabled yet. Apply scripts/migrations/0009-local-first-canonical.sql, run the Notion → Supabase backfill, then set LOCAL_FIRST_CANONICAL=enabled to flip this on.",
      docs: "docs/osborn-pa-cloud/16_LOCAL_FIRST_ARCHITECTURE.md#phase-c",
    },
    { status: 503 },
  );
}

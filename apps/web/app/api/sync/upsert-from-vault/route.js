// app/api/sync/upsert-from-vault/route.js
// Phase F — REAL implementation, gated by FEATURE_PHASE_F_VAULT_REVERSE.
//
// Design contract:
//   docs/osborn-pa-cloud/17_PHASE_F_REVERSE_FLOW_DESIGN.md §4-5
//   PR #2 Q1-Q5 answers approved 2026-05-10.
//
// Behaviour matrix:
//
//   bearer missing                              → 401 unauthorized
//   FEATURE_PHASE_F_VAULT_REVERSE != "enabled"  → 501 not_implemented (stub-compat)
//   invalid JSON                                → 400 invalid_json
//   payload missing required fields             → 400 missing_fields
//   entity not in { knowledge, goal, schedule } → 400 invalid_entity
//   entity = knowledge                          → 410 KNOWLEDGE_REVERSE_FLOW_RETIRED
//     (saved_urls is behind the legacy write fence; Reader status changes go
//      through /api/knowledge-read → knowledge_legacy_reader_status)
//   ref_id not a uuid                           → 400 invalid_ref_id
//   row not found in Supabase                   → 404 not_found
//   no whitelist fields after filter            → 200 ok, applied:false + rejected list
//   remote moved + non-notes conflict           → 409 conflict + diff payload
//   remote moved + notes-only conflict          → run 3-way merge (Q4)
//                                                  clean   → 200 ok, applied:true
//                                                  markers → 200 ok, applied:true, notes_merge:'markers'
//   otherwise                                   → 200 ok, applied:true
//
// This route NEVER writes to Notion. Notion is a downstream mirror of
// Supabase (ADR-015); the Supabase update propagates via the existing
// sync_log pipeline.

import { NextResponse } from 'next/server';
import { getSupabase } from '../../lib/knowledge/supabase.js';
import { resolveUserIdOrOwner, multiTenantReadsEnabled } from '../../lib/auth/resolve-user.js';
import {
  VALID_ENTITIES,
  applyWhitelist,
  detectConflict,
  mapGoalChanges,
  mapScheduleChanges,
  mergeNotes,
} from '../../../../lib/local/vault-reverse-flow.js';

export const FEATURE_FLAG = 'FEATURE_PHASE_F_VAULT_REVERSE';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function flagEnabled() {
  return process.env[FEATURE_FLAG] === 'enabled';
}

function authorised(request) {
  const inbox = process.env.INBOX_TOKEN;
  if (!inbox) return false;
  return (request.headers.get('authorization') || '') === `Bearer ${inbox}`;
}

function tableFor(entity) {
  if (entity === 'goal') return 'goals';
  if (entity === 'schedule') return 'calendar_events';
  return null;
}

function mapChanges(entity, accepted, existingRow, nowIso) {
  if (entity === 'goal') return mapGoalChanges(accepted);
  if (entity === 'schedule') return mapScheduleChanges(accepted);
  return {};
}

export async function POST(request) {
  if (!authorised(request)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  if (!flagEnabled()) {
    return NextResponse.json(
      {
        error: 'not_implemented',
        message:
          'Phase F vault reverse-flow is not enabled. ' +
          `Set ${FEATURE_FLAG}=enabled in the runtime env to activate.`,
        design_doc: 'docs/osborn-pa-cloud/17_PHASE_F_REVERSE_FLOW_DESIGN.md',
      },
      { status: 501 },
    );
  }

  // Owner/user scoping (design doc 37). While MULTI_TENANT_READS is off we
  // keep today's single-tenant behaviour untouched: every row already
  // belongs to the owner and the `user_id` column doesn't exist until
  // migration 0011 (Phase 3/4), so scoping by it would be wrong. Once the
  // flag is on we REQUIRE a resolved user and scope BOTH the read and the
  // write by user_id, so a vault POST can never read or overwrite another
  // tenant's row just by knowing its id (the route uses the anon key).
  let scopeUserId = null;
  if (multiTenantReadsEnabled()) {
    const { userId } = await resolveUserIdOrOwner(request);
    if (!userId) {
      return NextResponse.json(
        {
          error: 'forbidden',
          message:
            'MULTI_TENANT_READS is on but no user could be resolved ' +
            '(OWNER_USER_ID unset?). Refusing to write unscoped.',
        },
        { status: 403 },
      );
    }
    scopeUserId = userId;
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: 'invalid_json' }, { status: 400 });
  }
  if (!payload || typeof payload !== 'object') {
    return NextResponse.json({ error: 'invalid_payload' }, { status: 400 });
  }

  const { entity, ref_id, changes, last_seen_updated_at, last_seen_notes } = payload;
  const missing = [];
  if (!entity) missing.push('entity');
  if (!ref_id) missing.push('ref_id');
  if (!changes || typeof changes !== 'object') missing.push('changes');
  if (missing.length) {
    return NextResponse.json({ error: 'missing_fields', missing }, { status: 400 });
  }

  if (!VALID_ENTITIES.includes(entity)) {
    return NextResponse.json({ error: 'invalid_entity', entity }, { status: 400 });
  }
  if (entity === 'knowledge') {
    return NextResponse.json(
      { error: 'KNOWLEDGE_REVERSE_FLOW_RETIRED', use: '/api/knowledge-read' },
      { status: 410 },
    );
  }
  if (!UUID_RE.test(ref_id)) {
    return NextResponse.json({ error: 'invalid_ref_id', ref_id }, { status: 400 });
  }

  const { accepted, rejected } = applyWhitelist(entity, changes);
  if (Object.keys(accepted).length === 0) {
    return NextResponse.json(
      { ok: true, applied: false, reason: 'no_whitelisted_fields', rejected },
      { status: 200 },
    );
  }

  const table = tableFor(entity);
  const sb = getSupabase();

  let fetchQuery = sb.from(table).select('*').eq('id', ref_id);
  if (scopeUserId) fetchQuery = fetchQuery.eq('user_id', scopeUserId);
  const { data: existingRow, error: fetchErr } = await fetchQuery.maybeSingle();
  if (fetchErr) {
    return NextResponse.json(
      { error: 'supabase_fetch_failed', detail: fetchErr.message },
      { status: 500 },
    );
  }
  if (!existingRow) {
    return NextResponse.json({ error: 'not_found', entity, ref_id }, { status: 404 });
  }

  const nowIso = new Date().toISOString();
  const mapped = mapChanges(entity, accepted, existingRow, nowIso);

  const conflict = detectConflict({
    proposedFields: mapped,
    remoteUpdatedAt: existingRow.updated_at,
    lastSeenUpdatedAt: last_seen_updated_at,
    remoteRow: existingRow,
  });
  if (conflict.conflict) {
    return NextResponse.json(
      {
        error: 'conflict',
        ok: false,
        applied: false,
        remote_updated_at: existingRow.updated_at,
        your_last_seen_updated_at: last_seen_updated_at || null,
        conflicting_fields: conflict.conflicting_fields,
        remote_field_values: conflict.remote_field_values,
        message:
          'Remote row moved since you last saw it AND your changes overlap. ' +
          'Buffer locally and resolve before re-trying.',
      },
      { status: 409 },
    );
  }

  // Notes 3-way merge (Q4) — only when the remote moved AND we proposed
  // a notes change. The merge uses the watcher's `last_seen_notes` as
  // the common ancestor.
  let notesMergeMode = null;
  if ('notes' in mapped && conflict.remote_moved) {
    const merge = mergeNotes({
      base: last_seen_notes ?? '',
      remote: existingRow.notes ?? '',
      local: mapped.notes ?? '',
    });
    mapped.notes = merge.merged;
    notesMergeMode = merge.conflict ? 'markers' : 'clean';
  }

  // Bump updated_at so the next vault sync's conflict check observes this
  // write — otherwise a stale remote.updated_at would mask our change and
  // a subsequent legitimate edit could be misread as in-sync. The reported
  // applied_fields below stays semantic; this housekeeping bump is excluded.
  const writeBody = { ...mapped, updated_at: nowIso };

  let updateQuery = sb.from(table).update(writeBody).eq('id', ref_id);
  if (scopeUserId) updateQuery = updateQuery.eq('user_id', scopeUserId);
  const { data: updatedRow, error: writeErr } = await updateQuery.select('*').single();
  if (writeErr) {
    return NextResponse.json(
      { error: 'supabase_write_failed', detail: writeErr.message },
      { status: 500 },
    );
  }

  return NextResponse.json(
    {
      ok: true,
      applied: true,
      entity,
      ref_id,
      applied_fields: Object.keys(mapped),
      rejected_fields: rejected,
      remote_updated_at: updatedRow?.updated_at || nowIso,
      notes_merge: notesMergeMode,
    },
    {
      status: 200,
      headers: { 'Cache-Control': 'no-store' },
    },
  );
}

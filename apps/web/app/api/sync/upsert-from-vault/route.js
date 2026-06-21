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
import {
  VALID_ENTITIES,
  applyWhitelist,
  detectConflict,
  mapGoalChanges,
  mapKnowledgeChanges,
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
  if (entity === 'knowledge') return 'saved_urls';
  if (entity === 'goal') return 'goals';
  if (entity === 'schedule') return 'calendar_events';
  return null;
}

function mapChanges(entity, accepted, existingRow, nowIso) {
  if (entity === 'knowledge') return mapKnowledgeChanges(accepted, existingRow, nowIso);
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

  const { data: existingRow, error: fetchErr } = await sb
    .from(table)
    .select('*')
    .eq('id', ref_id)
    .maybeSingle();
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

  const { data: updatedRow, error: writeErr } = await sb
    .from(table)
    .update(mapped)
    .eq('id', ref_id)
    .select('*')
    .single();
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

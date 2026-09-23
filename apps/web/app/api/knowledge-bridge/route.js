import { persistCanonical } from '../lib/knowledge/canonical-store.js';
import { deriveCanonicalIdentity } from '../lib/knowledge/canonical-identity.js';
import { NextResponse } from 'next/server';
import { resolveAuthorizedUser } from '../lib/auth/resolve-user.js';
import { getServiceSupabase } from '../lib/knowledge/supabase.js';
import { recordBridgeEvent, bridgeError, requireBridge } from '../lib/bridge/service.js';
import { exportOwnedSource, readOutbox, ownedSource } from '../lib/bridge/repository.js';
import { parseStrict, fail } from '../lib/bridge/json.js';
import { validate } from '../lib/bridge/contracts.js';
async function identity(request) {
  const { userId } = await resolveAuthorizedUser(request);
  if (!userId) fail('scope_denied');
  return userId;
}
export async function GET(request) {
  try {
    const userId = await identity(request), sb = getServiceSupabase();
    const q = new URL(request.url).searchParams;
    if (q.get('action') === 'outbox') return NextResponse.json(await readOutbox(sb, { userId, workspaceId: q.get('workspace'), after: Number(q.get('after') || 0) }));
    fail('invalid_schema');
  } catch (error) { const r = bridgeError(error); return NextResponse.json(r.body, { status: r.status }); }
}
export async function POST(request) {
  try {
    const userId = await identity(request);
    // Stream bound prevents request.text() from buffering an unbounded body.
    const reader = request.body?.getReader(); if (!reader) fail('invalid_schema');
    const chunks = []; let size = 0;
    try { for (;;) { const { value, done } = await reader.read(); if (done) break; size += value.length; if (size > 65536) fail('input_limit'); chunks.push(Buffer.from(value)); } }
    finally { await reader.cancel(); }
    const body = parseStrict(Buffer.concat(chunks)), sb = getServiceSupabase();
    if (body.action === 'export' || body.action === 'preview') {
      return NextResponse.json(await exportOwnedSource(sb, { userId, savedId: body.id, versionId: body.version_id, grantId: body.grant_id,
        purpose: body.purpose, recipient: body.recipient, producerCommit: process.env.PA_BRIDGE_PRODUCER_COMMIT, buildClean: process.env.PA_BRIDGE_BUILD_CLEAN === "true", preview: body.action === 'preview' }));
    }
    if (body.action === 'control' && ['rights.changed','source.withdrawn','scope.revoked'].includes(body.event_type)) {
      await requireBridge(sb);
      if (body.event_type === 'rights.changed') {
        validate('RightsPolicy', body.config?.rights); validate('ProcessingGrant', body.config?.grant);
        if (body.config.rights.approved_by !== userId || body.config.grant.confirmed_by !== userId) fail('scope_denied');
      } else if (body.config != null) fail('invalid_schema');
      return NextResponse.json(await recordBridgeEvent(sb, { userId, id: body.id, event_id: body.event_id, event_type: body.event_type, expected_revision: body.expected_revision, config: body.config }));
    }
    if (body.action === 'link') {
      await requireBridge(sb);
      const { data, error } = await sb.rpc('pa_bridge_link', { p_user: userId, p_saved: body.id, p_item: body.content_item_id });
      if (error) fail(error.message?.includes('scope_denied') ? 'scope_denied' : 'mapping_conflict', 'Choose an owned canonical item; an existing mapping cannot be reassigned.');
      return NextResponse.json(data);
    }
    if (body.action === 'snapshot') {
      await requireBridge(sb);
      const { data, error } = await sb.from('saved_urls').select('id,title,url,content,channel,source_type').eq('id', body.id).eq('user_id', userId).maybeSingle();
      if (error || !data) fail('scope_denied');
      const identity = deriveCanonicalIdentity(data);
      const result = await persistCanonical({ identity, title: data.title, url: data.url, content: data.content,
        channel: data.channel, sourceType: data.source_type, savedUrlId: data.id }, { userId, scopeReads: true });
      if (!result?.versionId) fail('source_unavailable', 'Check migration readiness and resolve ambiguous canonical mappings; no snapshot was confirmed.');
      return NextResponse.json({ source_id: result.canonicalId, version_id: result.versionId, observation_basis: 'repair_time_not_original_capture', history_completeness: 'unknown' });
    }
    if (body.action === 'status') {
      await requireBridge(sb);
      const s = await ownedSource(sb, userId, body.id);
      return NextResponse.json({ source_id: s.version.source_id, version_id: s.version.version_id, scope: s.scope, state_revision: s.saved.bridge_revision, history_completeness: 'unknown' });
    }
    fail('invalid_schema');
  } catch (error) { const r = bridgeError(error); return NextResponse.json(r.body, { status: r.status }); }
}

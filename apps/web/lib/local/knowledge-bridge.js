import { getDb } from './db.js';
// Each intentional action is immutable in the local queue; retry reuses its stored event_id and CAS revision.
export async function enqueueKnowledgeAction({ id, status, revision, headers, valueFeedback }) {
  const db = getDb();
  if (!db) throw new Error('无法保存待同步操作，请恢复本地存储后重试。');
  const event_id = crypto.randomUUID();
  return db.transaction('rw', db.table('outbox'), db.table('sync_state'), async () => {
    const rows = await db.table('outbox').where('ref_id').equals(id).toArray();
    if (rows.some(r => r.status !== 'synced' && r.request?.url === '/api/knowledge-read' && !r.dedupe_key?.startsWith('knowledge:event:'))) {
      throw new Error('请先在同步状态中完成之前的阅读操作，再刷新列表后重试。');
    }
    const previous = rows.map(r => {
      try { return JSON.parse(r.request.body); } catch { return {}; }
    }).filter(b => b.event_id && Number.isSafeInteger(b.expected_revision));
    if (!Number.isSafeInteger(revision) && !previous.length) throw new Error('请联网刷新阅读列表，确认交接状态后重试。');
    const stored = await db.table('sync_state').get(`knowledge-revision:${id}`);
    const expected_revision = Math.max(revision ?? 0, stored?.state_revision || 0, ...previous.map(b => b.expected_revision + 1));
    const now = new Date().toISOString();
    await db.table('outbox').add({ entity: 'knowledge', op: 'patch', ref_id: id, dedupe_key: `knowledge:event:${event_id}`,
      request: { url: valueFeedback ? '/api/knowledge-brain' : '/api/knowledge-read', method: valueFeedback ? 'POST' : 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, ...(valueFeedback ? { action: 'value', value: valueFeedback.value, phase: valueFeedback.phase, reason: valueFeedback.reason } : { status }), event_id, expected_revision, occurred_at: now }) },
      status: 'pending', attempts: 0, last_attempt_at: null, last_error: null, created_at: now, updated_at: now });
    return event_id;
  });
}

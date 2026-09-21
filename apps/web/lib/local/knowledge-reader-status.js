const buckets = Object.freeze({ read: 'read', unread: 'read', star: 'star', unstar: 'star', archive: 'archive', unarchive: 'archive' });

/** Create once per UI intent; retries reuse the persisted body verbatim. */
export function knowledgeReaderMutation(id, status, headers) {
  if (!Object.hasOwn(buckets, status)) throw new Error('Invalid reader status');
  return { entity: 'knowledge', op: 'patch', ref_id: id, dedupeBucket: buckets[status],
    request: { url: '/api/knowledge-read', method: 'PATCH', headers,
      body: { id, status, event_uuid: globalThis.crypto.randomUUID() } } };
}

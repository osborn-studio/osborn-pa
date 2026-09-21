const buckets = Object.freeze({ read: 'read', unread: 'read', star: 'star', unstar: 'star', archive: 'archive', unarchive: 'archive' });

export function readerStatusBucket(status) { return buckets[status]; }

/** Secure RFC 4122 v4 identity, including browsers without randomUUID. */
export function createReaderEventUuid() {
  const crypto = globalThis.crypto;
  if (typeof crypto?.randomUUID === 'function') return crypto.randomUUID();
  if (typeof crypto?.getRandomValues !== 'function') {
    throw new Error('无法安全生成阅读操作编号，保存失败；请使用支持安全随机数的浏览器后重试。');
  }
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Create once per UI intent; retries reuse the persisted body verbatim. */
export function knowledgeReaderMutation(id, status, headers) {
  if (!Object.hasOwn(buckets, status)) throw new Error('Invalid reader status');
  return { entity: 'knowledge', op: 'patch', ref_id: id, dedupeBucket: buckets[status],
    request: { url: '/api/knowledge-read', method: 'PATCH', headers,
      body: { id, status, event_uuid: createReaderEventUuid() } } };
}

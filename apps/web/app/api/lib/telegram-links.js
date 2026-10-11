// Finds the link to save in a Telegram message. Entities first (Telegram's own parsing, including
// text_link whose visible text differs from the address), then the raw text. Entity offsets and lengths
// are UTF-16 code units, which is exactly how JavaScript indexes strings. Only http(s) links count.
const TRAILING = /[)\]}>"'”’。，、；：！？,.;:!?]+$/u;

function clean(candidate) {
  if (typeof candidate !== 'string') return null;
  const trimmed = candidate.trim().replace(TRAILING, '');
  try {
    const url = new URL(trimmed);
    return url.protocol === 'http:' || url.protocol === 'https:' ? trimmed : null;
  } catch {
    return null;
  }
}

function fromEntities(text, entities) {
  for (const entity of Array.isArray(entities) ? entities : []) {
    if (entity?.type === 'text_link') {
      const url = clean(entity.url);
      if (url) return url;
    } else if (entity?.type === 'url' && typeof text === 'string') {
      const url = clean(text.slice(entity.offset, entity.offset + entity.length));
      if (url) return url;
    }
  }
  return null;
}

function fromText(text) {
  if (typeof text !== 'string') return null;
  for (const match of text.matchAll(/https?:\/\/[^\s<>]+/giu)) {
    const url = clean(match[0]);
    if (url) return url;
  }
  return null;
}

/** The first http(s) link in a message's text or caption, or null. */
export function extractMessageUrl(message) {
  if (!message || typeof message !== 'object') return null;
  return fromEntities(message.text, message.entities)
    || fromEntities(message.caption, message.caption_entities)
    || fromText(message.text)
    || fromText(message.caption);
}

/** Telegram reply for a /api/knowledge-save outcome. */
export function linkSaveReply({ ok, status, title, tags, code, error } = {}) {
  if (ok && status === 'duplicate') return `📎 这篇文章你之前已经保存过了${title ? `\n${title}` : ''}`;
  if (ok && (status === 'saved' || status === 'queued')) {
    const tagLine = Array.isArray(tags) && tags.length ? `\n🏷️ ${tags.join(', ')}` : '';
    return `✅ 已保存到知识库${title ? `\n📌 ${title}` : ''}${tagLine}`;
  }
  return `❌ 链接保存失败${code || error ? `：${code || error}` : ''}`;
}

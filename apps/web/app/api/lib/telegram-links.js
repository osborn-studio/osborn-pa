// Finds the link to save in a Telegram message. Entities first (Telegram's own parsing, including
// text_link whose visible text differs from the address), then the raw text. Entity offsets and lengths
// are UTF-16 code units, which is exactly how JavaScript indexes strings. Only http(s) links count.
// Raw-text links only: prose punctuation glued to the end is dropped, a closing bracket only when the
// link has no matching opener (so https://en.wikipedia.org/wiki/Function_(mathematics) stays whole).
// Telegram's own entities already mark the exact link and are never trimmed (faithful capture).
const TRAILING_PUNCTUATION = /["'”’。，、；：！？,.;:!?]$/u;
const PAIRS = { ')': '(', ']': '[', '}': '{', '>': '<', '）': '（', '】': '【', '」': '「' };

function trimProse(candidate) {
  let s = candidate.trim();
  for (;;) {
    const last = s.slice(-1);
    if (TRAILING_PUNCTUATION.test(last)) { s = s.slice(0, -1); continue; }
    const opener = PAIRS[last];
    if (opener && s.split(opener).length - 1 < s.split(last).length - 1) { s = s.slice(0, -1); continue; }
    return s;
  }
}

function httpUrl(candidate) {
  if (typeof candidate !== 'string' || !candidate) return null;
  try {
    const url = new URL(candidate);
    return url.protocol === 'http:' || url.protocol === 'https:' ? candidate : null;
  } catch {
    return null;
  }
}

function fromEntities(text, entities) {
  for (const entity of Array.isArray(entities) ? entities : []) {
    if (entity?.type === 'text_link') {
      const url = httpUrl(entity.url);
      if (url) return url;
    } else if (entity?.type === 'url' && typeof text === 'string') {
      const url = httpUrl(text.slice(entity.offset, entity.offset + entity.length));
      if (url) return url;
    }
  }
  return null;
}

function fromText(text) {
  if (typeof text !== 'string') return null;
  for (const match of text.matchAll(/https?:\/\/[^\s<>]+/giu)) {
    const url = httpUrl(trimProse(match[0]));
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

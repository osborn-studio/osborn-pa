import { describe, it, expect } from 'vitest';
import { extractMessageUrl, linkSaveReply } from '../app/api/lib/telegram-links.js';

describe('extractMessageUrl', () => {
  it('returns null without a link', () => {
    expect(extractMessageUrl({ text: '明天下午三点开会' })).toBeNull();
    expect(extractMessageUrl(null)).toBeNull();
  });
  it('strips closing brackets and quotes but keeps query strings', () => {
    expect(extractMessageUrl({ text: '(see https://x.com/a/status/1?s=46)' })).toBe('https://x.com/a/status/1?s=46');
    expect(extractMessageUrl({ text: '“https://example.com/p”' })).toBe('https://example.com/p');
  });
  it('keeps balanced brackets and never trims entity links', () => {
    expect(extractMessageUrl({ text: 'see https://en.wikipedia.org/wiki/Function_(mathematics)。' })).toBe('https://en.wikipedia.org/wiki/Function_(mathematics)');
    const body = 'q https://a.example/search?';
    expect(extractMessageUrl({ text: body, entities: [{ type: 'url', offset: 2, length: body.length - 2 }] })).toBe('https://a.example/search?');
    expect(extractMessageUrl({ text: 'x', entities: [{ type: 'text_link', offset: 0, length: 1, url: 'https://en.wikipedia.org/wiki/Function_(mathematics)' }] }))
      .toBe('https://en.wikipedia.org/wiki/Function_(mathematics)');
  });
  it('prefers entities over raw text and ignores non-http entities', () => {
    const message = { text: 'mail me@x.com or read https://a.example/x', entities: [{ type: 'email', offset: 8, length: 8 }, { type: 'text_link', offset: 0, length: 4, url: 'https://b.example/y' }] };
    expect(extractMessageUrl(message)).toBe('https://b.example/y');
  });
  it('rejects javascript: and other schemes even inside text_link', () => {
    expect(extractMessageUrl({ text: 'x', entities: [{ type: 'text_link', offset: 0, length: 1, url: 'javascript:alert(1)' }] })).toBeNull();
    expect(extractMessageUrl({ text: 'tg://resolve?domain=x' })).toBeNull();
  });
  it('reads captions', () => {
    expect(extractMessageUrl({ caption: 'look https://x.com/c/status/3' })).toBe('https://x.com/c/status/3');
  });
});

describe('linkSaveReply', () => {
  it('formats saved, queued, duplicate and failure', () => {
    expect(linkSaveReply({ ok: true, status: 'saved', title: 'T', tags: ['a', 'b'] })).toBe('✅ 已保存到知识库\n📌 T\n🏷️ a, b');
    expect(linkSaveReply({ ok: true, status: 'queued', title: 'T' })).toBe('✅ 已保存到知识库\n📌 T');
    expect(linkSaveReply({ ok: true, status: 'duplicate', title: 'T' })).toBe('📎 这篇文章你之前已经保存过了\nT');
    expect(linkSaveReply({ ok: false, code: 'HTTP_401' })).toBe('❌ 链接保存失败：HTTP_401');
    expect(linkSaveReply({ ok: true, status: 'weird' })).toBe('❌ 链接保存失败');
  });
});

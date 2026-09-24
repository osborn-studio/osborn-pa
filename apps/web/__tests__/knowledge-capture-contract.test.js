import { describe, it, expect } from 'vitest';
import { parseCapture, normalizeCaptureUrl } from '../app/api/lib/knowledge/capture-contract.js';

const input = () => ({ type: 'url', content: 'https://example.com/a?source=book&utm_source=share', channel: 'chrome_clipper', capture: {
  contract_version: 2, client_event_uuid: 'cf267e8b-5409-4a01-a2aa-652447f43bf1', capture_epoch: 1,
  captured_at: '2026-09-13T01:00:00Z', capture_timezone: 'America/Los_Angeles', intent: 'manual', processing_mode: 'async',
  supplied_body: { format: 'markdown', text: '正文\n第二行', coverage: 'full_page' },
} });
const options = { now: new Date('2026-09-13T02:00:00Z'), accountTimezone: 'Asia/Shanghai' };
describe('versioned capture envelope', () => {
  it('preserves a frozen local date, semantic body hash, and conservative URL identity', () => {
    const result = parseCapture(input(), options);
    expect(result.local_date).toBe('2026-09-12');
    expect(result.url_norm).toBe('https://example.com/a?source=book');
    expect(result.body_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(result.identity_state).toBe('resolved');
  });
  it('ignores key order and transport IDs but detects changed semantic fields', () => {
    const a = input(); const b = structuredClone(a);
    b.capture = Object.fromEntries(Object.entries(b.capture).reverse()); b.request_id = 'new'; b.trace = 'new';
    expect(parseCapture(a, options).request_hash).toBe(parseCapture(b, options).request_hash);
    for (const [key, value] of [['capture_timezone', 'Asia/Shanghai'], ['captured_at', '2026-09-12T01:00:00Z'], ['capture_epoch', 2]]) {
      const changed = input(); changed.capture[key] = value;
      expect(parseCapture(changed, options).request_hash).not.toBe(parseCapture(a, options).request_hash);
    }
    b.capture.supplied_body.text += '补充';
    expect(parseCapture(b, options).request_hash).not.toBe(parseCapture(a, options).request_hash);
  });
  it('keeps retries stable even when account timezone or server time changes', () => {
    const a = input(); a.capture.capture_timezone = 'invalid'; a.capture.captured_at = '2026-09-14T01:00:00Z';
    const first = parseCapture(a, options);
    const later = parseCapture(a, { now: new Date('2026-09-15T01:00:00Z'), accountTimezone: 'UTC' });
    expect(first.request_hash).toBe(later.request_hash);
    expect(first.time_corrected).toBe(true);
    expect(first.timezone_source).toBe('account_fallback');
  });
  it('keeps offline historical events and marks short links as unresolved', () => {
    const a = input(); a.content = 'https://xhslink.com/a/abc'; a.capture.captured_at = '2025-01-01T01:00:00Z';
    expect(parseCapture(a, options)).toMatchObject({ local_date: '2024-12-31', identity_state: 'pending_resolution', time_corrected: false });
  });
  it.each(['file:///etc/passwd', 'javascript:alert(1)', 'https://user:pass@example.com', 'not a url'])('rejects unsupported URL %s', url => {
    expect(() => normalizeCaptureUrl(url)).toThrow();
  });
  it('does not reorder query params, drop source IDs or signed parameters', () => {
    expect(normalizeCaptureUrl('https://EXAMPLE.com/a/?s=1&t=2&source=3&ref=4&sig=5#part')).toBe('https://example.com/a/?s=1&t=2&source=3&ref=4&sig=5');
  });
  it.each([
    ['client_event_uuid', 'no'], ['capture_epoch', -1], ['capture_epoch', 1.5], ['contract_version', 3],
    ['captured_at', 'yesterday'], ['captured_at', '2026-02-30T00:00:00Z'], ['captured_at','0000-01-01T00:00:00Z'], ['captured_at','0999-01-01T00:00:00Z'], ['intent', 'pretend'], ['processing_mode', 'unknown'],
  ])('rejects invalid %s', (key, value) => {
    const a = input(); a.capture[key] = value; expect(() => parseCapture(a, options)).toThrow();
  });
  it('rejects oversized UTF-8 input and does not equate supplied coverage with verified completeness', () => {
    const a = input(); expect(parseCapture(a, options).extraction_state).toBe('pending');
    a.capture.supplied_body.text = '中'.repeat(750000);
    expect(() => parseCapture(a, options)).toThrow(/large/i);
  });
  it.each(['\u0000', '\ud800', '\udfff'])('rejects non-PostgreSQL text before persistence (%j)', invalid => {
    for (const field of ['content', 'channel', 'timezone', 'body']) {
      const a = input();
      if (field === 'body') a.capture.supplied_body.text += invalid;
      else if (field === 'timezone') a.capture.capture_timezone += invalid;
      else a[field] += invalid;
      expect(() => parseCapture(a, options)).toThrow(/Invalid.*text/i);
    }
  });
  it('preserves supplementary Unicode without replacement', () => {
    const a = input(); a.capture.supplied_body.text = '原文😀𠮷';
    expect(parseCapture(a, options).supplied_body.text).toBe(a.capture.supplied_body.text);
  });

});

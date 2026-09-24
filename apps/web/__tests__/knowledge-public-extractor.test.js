// All HTML and "network" fixtures in this file are SYNTHETIC. They exercise the
// extraction contract and transport safety; they are not real phone-share or
// publisher acceptance evidence.
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  EXTRACTOR_VERSION, ExtractionTransientError, LIMITS, articleToMarkdown, classifyAddress, comparableText, containerEvidence, coverageReport,
  createHttpsTransport, createStaticTransport, declaredBodySegments, extractArticleFromHtml, extractPublicArticle, fetchPublicPage, hasContinuationText,
  hashText, normalizeLanguage, parseIPv6, protectedChannel, resolveContentType, resolvePinnedAddress, sequenceCoverage, validatePublicUrl,
} from '../app/api/lib/knowledge/public-extractor.js';

const paragraph = (seed, length = 220) => `第${seed}段：本段用于合成测试，讨论技术研究、实验证据与方法论。`.repeat(Math.ceil(length / 30)).slice(0, length);
const article = ({ lang = 'zh-CN', head = '', paragraphs = 6, extra = '', title = '合成长文标题', bodyAttr = '' } = {}) =>
  `<!DOCTYPE html><html${lang ? ` lang="${lang}"` : ''}><head><meta charset="utf-8"><title>${title}</title>${head}</head>
  <body${bodyAttr}><nav><a href="/">首页</a></nav><article><h1>${title}</h1>
  ${Array.from({ length: paragraphs }, (_, i) => `<p>${paragraph(i + 1)}</p>`).join('\n')}${extra}</article>
  <script>document.title="pwned";window.leak="SECRET_SCRIPT"</script><footer>版权</footer></body></html>`;

const lookupFor = table => (host, options, callback) => {
  const entry = table[host];
  if (entry instanceof Error) return callback(entry);
  if (!entry) return callback(Object.assign(new Error('nx'), { code: 'ENOTFOUND' }));
  callback(null, entry.map(address => ({ address, family: address.includes(':') ? 6 : 4 })));
};

describe('address classification', () => {
  it.each([
    ['127.0.0.1', 'loopback'], ['10.1.2.3', 'private'], ['172.16.0.1', 'private'], ['172.31.255.255', 'private'],
    ['192.168.0.1', 'private'], ['169.254.169.254', 'link_local'], ['0.0.0.0', 'this_network'], ['100.64.0.1', 'shared_cgnat'],
    ['192.0.0.1', 'ietf_protocol'], ['192.0.2.1', 'documentation'], ['198.18.0.1', 'benchmark'], ['198.51.100.7', 'documentation'],
    ['203.0.113.9', 'documentation'], ['224.0.0.1', 'multicast'], ['240.0.0.1', 'reserved'], ['255.255.255.255', 'reserved'],
    ['::1', 'loopback'], ['::', 'unspecified'], ['::ffff:127.0.0.1', 'ipv4_mapped:loopback'], ['::ffff:7f00:1', 'ipv4_mapped:loopback'],
    ['::ffff:169.254.169.254', 'ipv4_mapped:link_local'], ['::ffff:10.0.0.1', 'ipv4_mapped:private'], ['::ffff:8.8.8.8', 'ipv4_mapped:embedded_ipv4'],
    ['::10.0.0.1', 'ipv4_compatible'], ['64:ff9b::10.0.0.1', 'nat64:private'], ['64:ff9b::808:808', 'nat64:embedded_ipv4'],
    ['fc00::1', 'unique_local'], ['fd12:3456::1', 'unique_local'], ['fe80::1', 'link_local'], ['fec0::1', 'site_local'],
    ['ff02::1', 'multicast'], ['100::1', 'discard'], ['2002:c0a8:101::', '6to4:private'], ['2002:0808:0808::', '6to4:embedded_ipv4'],
    ['2001::1', 'special_purpose'], ['2001:2::1', 'special_purpose'], ['2001:10::1', 'special_purpose'], ['2001:20::1', 'special_purpose'],
    ['2001:1ff:ffff::1', 'special_purpose'], ['2001:db8::1', 'documentation'], ['3fff::1', 'documentation'],
    ['1::1', 'non_global_unicast'], ['[fe80::1%en0]', 'link_local'], ['not-an-ip', 'unparseable_address'], ['1.2.3', 'unparseable_address'],
  ])('rejects %s as %s', (address, reason) => {
    expect(classifyAddress(address)).toEqual({ global: false, reason });
  });
  it.each(['8.8.8.8', '1.1.1.1', '203.0.114.1', '2606:4700::1111', '2400:3200::1', '2a00:1450:4001::1', '2001:200::1', '2001:4860:4860::8888'])('accepts global %s', address => {
    expect(classifyAddress(address)).toEqual({ global: true });
  });
  it('expands IPv6 forms exactly', () => {
    expect(parseIPv6('::ffff:1.2.3.4')).toEqual([0, 0, 0, 0, 0, 0xffff, 0x0102, 0x0304]);
    expect(parseIPv6('2001:db8::1')).toEqual([0x2001, 0xdb8, 0, 0, 0, 0, 0, 1]);
    expect(parseIPv6('1:2:3:4:5:6:7:8:9')).toBeNull(); expect(parseIPv6('1::2::3')).toBeNull(); expect(parseIPv6('::ffff:1.2.3.999')).toBeNull();
  });
});

describe('URL policy', () => {
  it.each([
    ['http://example.com/a', 'scheme_not_https'], ['ftp://example.com/a', 'scheme_not_https'],
    ['https://user:pw@example.com/a', 'credentials_in_url'], ['https://user@example.com/a', 'credentials_in_url'],
    ['https://example.com:8443/a', 'nonstandard_port'], ['https://example.com:80/a', 'nonstandard_port'],
    ['https://127.0.0.1/a', 'ip_literal_host'], ['https://8.8.8.8/a', 'ip_literal_host'], ['https://[::1]/a', 'ip_literal_host'],
    ['https://[2606:4700::1]/a', 'ip_literal_host'], ['https://0x7f000001/', 'ip_literal_host'], ['https://2130706433/', 'ip_literal_host'],
    ['https://localhost/a', 'hostname_invalid'], ['https://intranet/a', 'hostname_invalid'],
    ['https://foo.localhost/a', 'hostname_reserved'], ['https://metadata.google.internal/computeMetadata/v1/', 'hostname_reserved'],
    ['https://instance-data.ec2.internal/', 'hostname_reserved'], ['https://kubernetes.default.svc/', 'hostname_reserved'],
    ['https://printer.local/', 'hostname_reserved'], ['https://db.corp/', 'hostname_reserved'], ['https://x.onion/', 'hostname_reserved'],
    ['https://1.0.0.10.in-addr.arpa/', 'hostname_reserved'], ['not a url', 'invalid_url'], [42, 'url_too_long_or_invalid'],
    ['https://example.com/' + 'a'.repeat(9000), 'url_too_long_or_invalid'], ['https://exa mple.com/', 'invalid_url'],
  ])('rejects %s (%s)', (input, reason) => {
    expect(validatePublicUrl(input)).toEqual({ ok: false, reason });
  });
  it('normalizes accepted URLs without fragments or trailing dots', () => {
    const result = validatePublicUrl('https://Example.COM./path?q=1#section');
    expect(result.ok).toBe(true); expect(result.url.href).toBe('https://example.com/path?q=1');
    expect(validatePublicUrl('https://example.com:443/a').url.href).toBe('https://example.com/a');
  });
  it('identifies the three protected channels honestly', () => {
    expect(protectedChannel('mp.weixin.qq.com')).toBe('wechat'); expect(protectedChannel('www.xiaohongshu.com')).toBe('xiaohongshu');
    expect(protectedChannel('xhslink.com')).toBe('xiaohongshu'); expect(protectedChannel('www.xiaoyuzhoufm.com')).toBe('xiaoyuzhou');
    expect(protectedChannel('example.com')).toBeNull(); expect(protectedChannel('notxiaohongshu.com')).toBeNull();
  });
});

describe('DNS pinning', () => {
  it('refuses a host when ANY resolved address is not global', async () => {
    const lookup = lookupFor({ 'mixed-synthetic.com': ['8.8.8.8', '10.0.0.5'], 'v6-synthetic.com': ['2606:4700::1', '::ffff:127.0.0.1'] });
    expect(await resolvePinnedAddress('mixed-synthetic.com', lookup)).toEqual({ ok: false, reason: 'address_not_global' });
    expect(await resolvePinnedAddress('v6-synthetic.com', lookup)).toEqual({ ok: false, reason: 'address_not_global' });
  });
  it('returns the single address that the connection must use', async () => {
    const lookup = lookupFor({ 'ok-synthetic.com': ['203.0.114.9', '2606:4700::1'] });
    expect(await resolvePinnedAddress('ok-synthetic.com', lookup)).toEqual({ ok: true, address: '203.0.114.9', family: 4, addresses: ['203.0.114.9', '2606:4700::1'] });
  });
  it('treats NXDOMAIN as terminal and other resolver errors as transient', async () => {
    expect(await resolvePinnedAddress('missing-synthetic.com', lookupFor({}))).toEqual({ ok: false, reason: 'dns_not_found' });
    await expect(resolvePinnedAddress('down-synthetic.com', lookupFor({ 'down-synthetic.com': Object.assign(new Error('x'), { code: 'ETIMEOUT' }) })))
      .rejects.toBeInstanceOf(ExtractionTransientError);
    expect(await resolvePinnedAddress('empty-synthetic.com', lookupFor({ 'empty-synthetic.com': [] }))).toEqual({ ok: false, reason: 'dns_not_found' });
    expect(await resolvePinnedAddress('weird-synthetic.com', (h, o, cb) => cb(null, [{ address: 'evil' }]))).toEqual({ ok: false, reason: 'dns_invalid_record' });
  });
  it('bounds a resolver that never calls back and ignores its late answer', async () => {
    const limits = { ...LIMITS, dnsTimeoutMs: 20 }; let late;
    const stuck = (host, options, callback) => { late = callback; };
    await expect(resolvePinnedAddress('stuck-synthetic.com', stuck, limits)).rejects.toMatchObject({ code: 'dns_timeout' });
    expect(() => late(null, [{ address: '203.0.114.9', family: 4 }])).not.toThrow(); // late callback is a no-op
    const throwing = () => { throw new Error('resolver crashed SECRET'); };
    await expect(resolvePinnedAddress('crash-synthetic.com', throwing, limits)).rejects.toMatchObject({ code: 'dns_failed' });
  });
  it('fetchPublicPage applies the DNS deadline from its limits', async () => {
    const limits = { ...LIMITS, dnsTimeoutMs: 10 };
    await expect(fetchPublicPage('https://stuck-synthetic.com/a', { lookup: () => {}, transport: async () => { throw new Error('must not connect'); }, limits }))
      .rejects.toMatchObject({ code: 'dns_timeout' });
  });
});

function fakeRequest(plan) {
  const captured = []; const handles = { req: null, response: null };
  const request = options => {
    captured.push(options);
    const req = new EventEmitter(); req.destroyed = false; handles.req = req;
    req.destroy = () => { req.destroyed = true; if (handles.response && !handles.response.destroyed) handles.response.destroy(); };
    req.setTimeout = () => req;
    req.end = () => {
      setImmediate(() => {
        if (req.destroyed) return;
        const socket = new EventEmitter(); req.emit('socket', socket);
        if (plan.neverConnect) return;
        socket.emit('connect');
        if (plan.neverRespond) return;
        const chunks = plan.chunks ?? [plan.body ?? Buffer.alloc(0)];
        // An endless body must push asynchronously; a synchronous push loop would never yield to timers.
        const response = plan.endless
          ? new Readable({ read() { setImmediate(() => { if (!this.destroyed) this.push(Buffer.alloc(100, 97)); }); } })
          : Readable.from(chunks.map(chunk => (Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))));
        response.statusCode = plan.status ?? 200; response.headers = plan.headers ?? { 'content-type': 'text/html; charset=utf-8' };
        handles.response = response;
        req.emit('response', response);
      });
    };
    return req;
  };
  return { request, captured, handles };
}
const pinned = { url: new URL('https://pinned-synthetic.com/path?x=1'), hostname: 'pinned-synthetic.com', address: '203.0.114.9', family: 4 };

describe('https transport', () => {
  it('pins the socket to the validated address and keeps TLS/Host on the hostname', async () => {
    const fake = fakeRequest({ body: '<p>ok</p>' });
    const result = await createHttpsTransport({ request: fake.request })(pinned);
    expect(result.status).toBe(200); expect(result.body.toString()).toBe('<p>ok</p>');
    const [options] = fake.captured;
    expect(options.host).toBe('pinned-synthetic.com'); expect(options.servername).toBe('pinned-synthetic.com'); expect(options.port).toBe(443);
    expect(options.path).toBe('/path?x=1'); expect(options.agent).toBe(false); expect(options.rejectUnauthorized).toBe(true);
    expect(options.headers.Host).toBe('pinned-synthetic.com');
    expect(Object.keys(options.headers).map(key => key.toLowerCase())).not.toEqual(expect.arrayContaining(['cookie', 'authorization', 'referer']));
    await new Promise(resolve => options.lookup('pinned-synthetic.com', { all: true }, (error, records) => { expect(records).toEqual([{ address: '203.0.114.9', family: 4 }]); resolve(); }));
    await new Promise(resolve => options.lookup('pinned-synthetic.com', {}, (error, address, family) => { expect([address, family]).toEqual(['203.0.114.9', 4]); resolve(); }));
  });
  it('decompresses gzip bodies and refuses unknown encodings instead of guessing', async () => {
    const gz = fakeRequest({ body: gzipSync(Buffer.from('<p>压缩</p>')), headers: { 'content-type': 'text/html', 'content-encoding': 'gzip' } });
    expect((await createHttpsTransport({ request: gz.request })(pinned)).body.toString()).toBe('<p>压缩</p>');
    const odd = fakeRequest({ endless: true, headers: { 'content-type': 'text/html', 'content-encoding': 'zstd' } });
    expect(await createHttpsTransport({ request: odd.request })(pinned)).toMatchObject({ body: null, reason: 'unsupported_content_encoding' });
    // No background drain: the endless response and the request are torn down immediately.
    expect(odd.handles.response.destroyed).toBe(true); expect(odd.handles.req.destroyed).toBe(true);
  });
  it('tears down request and response on every early terminal path', async () => {
    const limits = { ...LIMITS, maxWireBytes: 500, bodyTimeoutMs: 20 };
    const oversize = fakeRequest({ endless: true });
    expect(await createHttpsTransport({ request: oversize.request, limits })(pinned)).toMatchObject({ body: null, reason: 'oversize' });
    expect(oversize.handles.response.destroyed).toBe(true); expect(oversize.handles.req.destroyed).toBe(true);
    const corrupt = fakeRequest({ body: Buffer.from('not gzip at all'), headers: { 'content-type': 'text/html', 'content-encoding': 'gzip' } });
    expect(await createHttpsTransport({ request: corrupt.request })(pinned)).toMatchObject({ body: null, reason: 'decode_failed' });
    expect(corrupt.handles.req.destroyed).toBe(true);
    const slow = fakeRequest({ endless: true }); const slowLimits = { ...LIMITS, maxWireBytes: Number.MAX_SAFE_INTEGER, maxHtmlBytes: Number.MAX_SAFE_INTEGER, bodyTimeoutMs: 15 };
    await expect(createHttpsTransport({ request: slow.request, limits: slowLimits })(pinned)).rejects.toMatchObject({ code: 'body_timeout' });
    expect(slow.handles.response.destroyed).toBe(true); expect(slow.handles.req.destroyed).toBe(true);
    const ok = fakeRequest({ body: '<p>fine</p>' });
    expect((await createHttpsTransport({ request: ok.request })(pinned)).body.toString()).toBe('<p>fine</p>');
  });
  it('never truncates: oversize wire or decompressed bodies are refused whole', async () => {
    const limits = { ...LIMITS, maxWireBytes: 1000, maxHtmlBytes: 1000 };
    const big = fakeRequest({ chunks: [Buffer.alloc(600, 97), Buffer.alloc(600, 98)] });
    expect(await createHttpsTransport({ request: big.request, limits })(pinned)).toMatchObject({ body: null, reason: 'oversize' });
    const bomb = fakeRequest({ body: gzipSync(Buffer.alloc(50000, 97)), headers: { 'content-type': 'text/html', 'content-encoding': 'gzip' } });
    expect(await createHttpsTransport({ request: bomb.request, limits })(pinned)).toMatchObject({ body: null, reason: 'oversize' });
    const fits = fakeRequest({ chunks: [Buffer.alloc(400, 97), Buffer.alloc(400, 98)] });
    expect((await createHttpsTransport({ request: fits.request, limits })(pinned)).body.length).toBe(800);
  });
  it('bounds connect and header waits with transient errors', async () => {
    const limits = { ...LIMITS, connectTimeoutMs: 20, headersTimeoutMs: 20, bodyTimeoutMs: 20 };
    await expect(createHttpsTransport({ request: fakeRequest({ neverConnect: true }).request, limits })(pinned)).rejects.toMatchObject({ code: 'connect_timeout' });
    const stalled = fakeRequest({ neverRespond: true });
    const original = stalled.request;
    const request = options => { const req = original(options); setTimeout(() => req.emit('timeout'), 5); return req; };
    await expect(createHttpsTransport({ request, limits })(pinned)).rejects.toMatchObject({ code: 'headers_timeout' });
    const neverConnect = fakeRequest({ neverConnect: true });
    await expect(createHttpsTransport({ request: neverConnect.request, limits })(pinned)).rejects.toMatchObject({ code: 'connect_timeout' });
    expect(neverConnect.handles.req.destroyed).toBe(true);
  });
  it('enforces an absolute header deadline even if the socket never emits idle timeout', async () => {
    const peer = fakeRequest({ neverRespond: true });
    await expect(createHttpsTransport({ request: peer.request, limits: { ...LIMITS, connectTimeoutMs: 100, headersTimeoutMs: 15 } })(pinned))
      .rejects.toMatchObject({ code: 'headers_timeout' });
    expect(peer.handles.req.destroyed).toBe(true);
  });
  it('maps a synchronous request construction failure to the fixed transient code', async () => {
    const broken = { request: () => { throw new Error('boom SECRET'); } };
    const error = await createHttpsTransport(broken)(pinned).catch(e => e);
    expect(error).toBeInstanceOf(ExtractionTransientError); expect(error).toMatchObject({ code: 'request_failed' });
    expect(String(error.message)).not.toContain('SECRET');
    const errorEmitter = { request: () => { const req = new EventEmitter(); req.destroy = () => {}; req.end = () => setImmediate(() => req.emit('error', new Error('ECONNRESET SECRET'))); return req; } };
    await expect(createHttpsTransport(errorEmitter)(pinned)).rejects.toMatchObject({ code: 'request_failed' });
  });
});

describe('fetchPublicPage redirects and refusals', () => {
  const trace = () => {
    const calls = []; const lookups = [];
    const transport = async ({ url, address, ...rest }) => {
      calls.push({ href: url.href, address, keys: Object.keys(rest) });
      const routes = {
        'https://a-synthetic.com/start': { status: 302, headers: { location: '/second', 'set-cookie': 'session=SECRET' } },
        'https://a-synthetic.com/second': { status: 301, headers: { location: 'https://b-synthetic.com/final' } },
        'https://b-synthetic.com/final': { status: 200, headers: { 'content-type': 'text/html' }, body: Buffer.from(article()) },
        'https://a-synthetic.com/to-http': { status: 302, headers: { location: 'http://a-synthetic.com/plain' } },
        'https://a-synthetic.com/to-private': { status: 302, headers: { location: 'https://private-synthetic.com/x' } },
        'https://a-synthetic.com/to-port': { status: 307, headers: { location: 'https://a-synthetic.com:8443/x' } },
        'https://a-synthetic.com/loop': { status: 302, headers: { location: '/loop' } },
        'https://a-synthetic.com/no-location': { status: 302, headers: {} },
        'https://a-synthetic.com/forbidden': { status: 403, headers: {} },
        'https://a-synthetic.com/gone': { status: 410, headers: {} },
        'https://a-synthetic.com/down': { status: 503, headers: {} },
        'https://a-synthetic.com/limited': { status: 429, headers: {} },
        'https://a-synthetic.com/pdf': { status: 200, headers: { 'content-type': 'application/pdf' }, body: Buffer.from('%PDF') },
        'https://a-synthetic.com/teapot': { status: 418, headers: {} },
        'https://a-synthetic.com/huge': { status: 200, headers: { 'content-type': 'text/html' }, body: null, reason: 'oversize' },
      };
      const entry = routes[url.href] ?? { status: 404, headers: {} };
      return { ...entry, body: entry.body ?? null, reason: entry.reason ?? null };
    };
    const lookup = (host, options, callback) => {
      lookups.push(host);
      const table = { 'a-synthetic.com': '203.0.114.1', 'b-synthetic.com': '203.0.114.2', 'private-synthetic.com': '10.0.0.1' };
      callback(null, [{ address: table[host], family: 4 }]);
    };
    return { calls, lookups, transport, lookup };
  };
  it('revalidates and re-resolves every hop, pins each connection and forwards nothing', async () => {
    const t = trace();
    const page = await fetchPublicPage('https://a-synthetic.com/start', t);
    expect(page).toMatchObject({ ok: true, status: 200, url: 'https://b-synthetic.com/final', redirects: 2 });
    expect(t.lookups).toEqual(['a-synthetic.com', 'a-synthetic.com', 'b-synthetic.com']);
    expect(t.calls.map(c => c.address)).toEqual(['203.0.114.1', '203.0.114.1', '203.0.114.2']);
    for (const call of t.calls) expect(call.keys).toEqual(['hostname', 'family']); // no headers/cookies travel between hops
  });
  it.each([
    ['https://a-synthetic.com/to-http', 'blocked', 'redirect_rejected:scheme_not_https'],
    ['https://a-synthetic.com/to-private', 'blocked', 'address_not_global'],
    ['https://a-synthetic.com/to-port', 'blocked', 'redirect_rejected:nonstandard_port'],
    ['https://a-synthetic.com/loop', 'blocked', 'too_many_redirects'],
    ['https://a-synthetic.com/no-location', 'failed', 'redirect_without_location'],
    ['https://a-synthetic.com/forbidden', 'blocked', 'access_denied:403'],
    ['https://a-synthetic.com/gone', 'failed', 'not_found:410'],
    ['https://a-synthetic.com/missing', 'failed', 'not_found:404'],
    ['https://a-synthetic.com/pdf', 'failed', 'unsupported_content_type'],
    ['https://a-synthetic.com/teapot', 'failed', 'http_418'],
    ['https://a-synthetic.com/huge', 'blocked', 'oversize'],
    ['https://mp.weixin.qq.com/s/abc', 'blocked', 'protected_channel:wechat'],
    ['https://xhslink.com/a/b', 'blocked', 'protected_channel:xiaohongshu'],
    ['https://www.xiaoyuzhoufm.com/episode/1', 'blocked', 'protected_channel:xiaoyuzhou'],
    ['http://a-synthetic.com/plain', 'blocked', 'unsupported_url:scheme_not_https'],
    ['https://169.254.169.254/latest/meta-data', 'blocked', 'unsupported_url:ip_literal_host'],
  ])('%s → %s %s', async (input, outcome, reason) => {
    const t = trace();
    expect(await fetchPublicPage(input, t)).toMatchObject({ ok: false, outcome, reason });
    if (reason.startsWith('protected_channel') || reason.startsWith('unsupported_url')) { expect(t.calls).toEqual([]); expect(t.lookups).toEqual([]); }
  });
  it('treats 5xx/429 as transient and honours the redirect ceiling exactly', async () => {
    const t = trace();
    await expect(fetchPublicPage('https://a-synthetic.com/down', t)).rejects.toMatchObject({ code: 'http_503' });
    await expect(fetchPublicPage('https://a-synthetic.com/limited', t)).rejects.toMatchObject({ code: 'http_429' });
    const loops = trace();
    await fetchPublicPage('https://a-synthetic.com/loop', loops);
    expect(loops.calls).toHaveLength(LIMITS.maxRedirects + 1);
  });
  it('a rebinding resolver cannot move the connection after validation', async () => {
    let n = 0; const seen = [];
    const lookup = (host, options, callback) => { n++; callback(null, [{ address: n === 1 ? '203.0.114.1' : '127.0.0.1', family: 4 }]); };
    const transport = async ({ address }) => { seen.push(address); return { status: 302, headers: { location: '/again' }, body: null, reason: null }; };
    expect(await fetchPublicPage('https://a-synthetic.com/x', { lookup, transport })).toMatchObject({ ok: false, outcome: 'blocked', reason: 'address_not_global', redirects: 1 });
    expect(seen).toEqual(['203.0.114.1']);
  });
});

describe('article extraction contract (synthetic fixtures)', () => {
  const url = 'https://a-synthetic.com/post';
  it('publishes complete longform markdown from a plain article with declared language, without script text or tags', async () => {
    const result = await extractArticleFromHtml(Buffer.from(article()), url);
    expect(result).toMatchObject({ outcome: 'complete', reason: null, article_format: 'longform', language: 'zh-CN', original_title: '合成长文标题' });
    expect(result.body_text).not.toMatch(/<[a-z!/]/i); expect(result.body_text).not.toMatch(/SECRET_SCRIPT|pwned/);
    expect(result.body_text.startsWith('# 合成长文标题') || result.body_text.includes('第1段')).toBe(true);
    expect(result.checks).toMatchObject({ container: 'article', container_blocks: 7, uncovered_container_blocks: 0, extracted_blocks_outside_container: 0, container_images: 0, paragraph_count: 6 });
  });
  it('is partial, never complete, when Readability drops the final paragraph of the source container', async () => {
    // Readability prunes elements whose class matches its unlikely-candidate list; the original text is then missing.
    const html = article({ paragraphs: 6 }).replace(`<p>${paragraph(6)}</p>`, `<p class="extra">${paragraph(6)}</p>`);
    const result = await extractArticleFromHtml(Buffer.from(html), url);
    expect(result).toMatchObject({ outcome: 'partial', reason: 'container_text_not_covered' });
    expect(result.body_text).not.toContain('第6段'); expect(result.checks.uncovered_container_blocks).toBe(1);
    expect(result).not.toHaveProperty('article_format');
  });
  it('coverage is by content, so Markdown syntax cannot inflate a shorter extraction into complete', async () => {
    // Heavy inline markup makes the Markdown LONGER than the declared articleBody, yet paragraph 7 is missing.
    const inflated = Array.from({ length: 6 }, (_, i) => `<p>${paragraph(i + 1).split('').map(ch => `<strong><a href="https://x-synthetic.com/${i}">${ch}</a></strong>`).join('')}</p>`).join('');
    const declared = Array.from({ length: 7 }, (_, i) => paragraph(i + 1)).join('\n');
    const html = article({ paragraphs: 0, extra: inflated, head: `<script type="application/ld+json">{"@type":"Article","articleBody":${JSON.stringify(declared)}}</script>` });
    const result = await extractArticleFromHtml(Buffer.from(html), url);
    expect(result.body_text.length).toBeGreaterThan(declared.length);
    expect(result).toMatchObject({ outcome: 'partial', reason: 'declared_body_not_covered' });
    expect(result.checks.uncovered_declared_segments).toBeGreaterThan(0);
    const covered = article({ head: `<script type="application/ld+json">{"@type":"Article","articleBody":${JSON.stringify(Array.from({ length: 6 }, (_, i) => paragraph(i + 1)).join('\n'))}}</script>` });
    expect(await extractArticleFromHtml(Buffer.from(covered), url)).toMatchObject({ outcome: 'complete', checks: { uncovered_declared_segments: 0 } });
  });
  it('images and embedded media in the source article keep the outcome partial: a placeholder is not the original', async () => {
    const withImage = await extractArticleFromHtml(Buffer.from(article({ extra: '<figure><img src="https://x-synthetic.com/chart.png" alt="图表"><figcaption>图表说明文字。</figcaption></figure>' })), url);
    expect(withImage).toMatchObject({ outcome: 'partial', reason: 'images_omitted', checks: { container_images: 1 } });
    expect(withImage.body_text).toContain('[image: 图表]');
    const withVideo = await extractArticleFromHtml(Buffer.from(article({ extra: '<video src="https://x-synthetic.com/v.mp4"></video>' })), url);
    expect(withVideo).toMatchObject({ outcome: 'partial', reason: 'media_omitted', checks: { container_media: 1 } });
  });
  it('requires exactly one explicit article container', async () => {
    const none = article().replace('<article>', '<div>').replace('</article>', '</div>');
    expect(await extractArticleFromHtml(Buffer.from(none), url)).toMatchObject({ outcome: 'partial', reason: 'no_explicit_article_container', checks: { container: null } });
    const two = article({ extra: `</article><article><p>${paragraph(8)}</p><p>${paragraph(9)}</p>` });
    expect(await extractArticleFromHtml(Buffer.from(two), url)).toMatchObject({ outcome: 'partial', reason: 'multiple_article_containers' });
    const main = article().replace('<article>', '<main>').replace('</article>', '</main>');
    expect(await extractArticleFromHtml(Buffer.from(main), url)).toMatchObject({ outcome: 'complete', checks: { container: 'main' } });
    const itemprop = article().replace('<article>', '<div itemprop="articleBody">').replace('</article>', '</div>');
    expect(await extractArticleFromHtml(Buffer.from(itemprop), url)).toMatchObject({ outcome: 'complete', checks: { container: 'itemprop' } });
  });
  it('a container with text that Readability moved outside or pruned as chrome stays partial', async () => {
    const share = article({ extra: '<div class="social share"><span>分享到朋友圈</span></div>' });
    expect(await extractArticleFromHtml(Buffer.from(share), url)).toMatchObject({ outcome: 'partial', reason: 'container_text_not_covered' });
  });
  it('is short, not longform, when the article is brief; language null when undeclared', async () => {
    const result = await extractArticleFromHtml(Buffer.from(article({ lang: '', paragraphs: 3 })), url);
    expect(result).toMatchObject({ outcome: 'complete', article_format: 'short', language: null });
  });
  it.each([
    ['login form', article({ paragraphs: 1, extra: '<form><input type="password"></form>' }), 'blocked', 'login_required'],
    ['declared paywall', article({ head: '<script type="application/ld+json">{"@type":"NewsArticle","isAccessibleForFree":false}</script>' }), 'partial', 'paywall_declared'],
    ['nested paywall part', article({ head: '<script type="application/ld+json">{"@type":"NewsArticle","hasPart":{"@type":"WebPageElement","isAccessibleForFree":"False"}}</script>' }), 'partial', 'paywall_declared'],
    ['paywall markup', article({ extra: '<div class="Paywall-overlay">订阅</div>' }), 'partial', 'paywall_markup'],
    ['continuation link', article({ extra: '<p><a href="/p2">阅读全文</a></p>' }), 'partial', 'continuation_detected'],
    ['spaced continuation link', article({ extra: '<p><a href="/p2">Continue reading</a></p>' }), 'partial', 'continuation_detected'],
    ['spaced read more link with whitespace', article({ extra: '<p><a href="/p2">Read\n   more</a></p>' }), 'partial', 'continuation_detected'],
    ['next page button pruned by Readability but present in source', article({ extra: '<button>Next page</button>' }), 'partial', 'continuation_detected'],
    ['pagination markup pruned by Readability but present in source', article({ extra: '<div class="pagination"><a href="/p2">2</a></div>' }), 'partial', 'continuation_detected'],
    ['remaining percent marker', article({ extra: '<div class="expand">剩余 60% 未读</div>' }), 'partial', 'continuation_detected'],
    ['rel next', article({ head: '<link rel="next" href="/page/2">' }), 'partial', 'continuation_detected'],
    ['og:type website', article({ head: '<meta property="og:type" content="website">' }), 'partial', 'not_article_page'],
    ['declared body has extra sentences', article({ head: `<script type="application/ld+json">{"@type":"Article","articleBody":${JSON.stringify(paragraph(1) + '\n' + paragraph(9, 400))}}</script>` }), 'partial', 'declared_body_not_covered'],
    ['single paragraph', article({ paragraphs: 1 }), 'partial', 'low_readability_confidence'],
    ['tiny page', '<html><body><p>太短</p></body></html>', 'failed', 'no_article_found'],
    ['listing page', `<html><body>${Array.from({ length: 30 }, (_, i) => `<div><a href="/${i}">条目${i}</a></div>`).join('')}</body></html>`, 'failed', 'no_article_found'],
  ])('%s → %s', async (_, html, outcome, reason) => {
    const result = await extractArticleFromHtml(Buffer.from(html), url);
    expect(result).toMatchObject({ outcome, reason });
    if (outcome !== 'partial') expect(result.body_text).toBe(''); else expect(result.body_text.length).toBeGreaterThan(0);
    expect(result).not.toHaveProperty('article_format');
  });
  it('accepts og:type article and JSON-LD bodies it fully covers', async () => {
    const html = article({ head: `<meta property="og:type" content="article"><script type="application/ld+json">{"@type":"Article","articleBody":${JSON.stringify(paragraph(1, 100))}}</script>` });
    expect(await extractArticleFromHtml(Buffer.from(html), url)).toMatchObject({ outcome: 'complete' });
  });
  it('refuses oversize HTML and oversize extracted bodies rather than truncating', async () => {
    const limits = { ...LIMITS, maxHtmlBytes: 500 };
    expect(await extractArticleFromHtml(Buffer.from(article()), url, { limits })).toMatchObject({ outcome: 'blocked', reason: 'oversize' });
    const tiny = { ...LIMITS, maxBodyBytes: 300 };
    expect(await extractArticleFromHtml(Buffer.from(article()), url, { limits: tiny })).toMatchObject({ outcome: 'blocked', reason: 'oversize', body_text: '' });
  });
  it('decodes by HTTP charset, then meta, then UTF-8 default', async () => {
    const gbk = new TextEncoder();
    expect(resolveContentType(gbk.encode('<html><head><title>x</title></head>'), 'text/html; charset=GBK')).toBe('text/html; charset=GBK');
    expect(resolveContentType(Buffer.from('<meta charset="gb2312">'), 'text/html')).toBe('text/html');
    expect(resolveContentType(Buffer.from('<html>'), 'text/html')).toBe('text/html; charset=utf-8');
    expect(resolveContentType(Buffer.from([0xef, 0xbb, 0xbf, 0x3c]), 'text/html')).toBe('text/html');
    const result = await extractArticleFromHtml(Buffer.from(article().replace('<meta charset="utf-8">', '')), url, { contentType: 'text/html' });
    expect(result.original_title).toBe('合成长文标题');
  });
  it('renders lists, quotes, code, images and links as inert markdown', async () => {
    const html = `<html><head><meta charset="utf-8"></head><body><article><h2>标题</h2>
      <p>${paragraph(1)}</p><p>${paragraph(2)}</p><ul><li>甲 <a href="https://x-synthetic.com/a">链接</a></li><li>乙 <a href="javascript:alert(1)">脚本</a></li></ul>
      <blockquote><p>引用一句。</p></blockquote><pre>code \`\`\` fence</pre><img src="https://x-synthetic.com/i.png" alt="图一"><img src="x.png">
      <table><tr><td>a|b</td><td>c</td></tr></table><p><strong>粗</strong> <em>斜</em> <code>c</code></p></article></body></html>`;
    const result = await extractArticleFromHtml(Buffer.from(html), url);
    const text = result.body_text;
    expect(text).toContain('## 标题'); expect(text).toContain('- 甲 [链接](https://x-synthetic.com/a)'); expect(text).toContain('- 乙 脚本');
    expect(text).toContain('> 引用一句。'); expect(text).toContain("```\ncode ''' fence\n```"); expect(text).toContain('[image: 图一]'); expect(text).toContain('[image: 2]');
    expect(text).toContain('| a\\|b | c |'); expect(text).toContain('**粗** *斜* `c`'); expect(text).not.toMatch(/javascript:|<img|<a /);
    expect(result.checks.image_count).toBe(2);
    expect(result).toMatchObject({ outcome: 'partial', reason: 'images_omitted', checks: { uncovered_container_blocks: 0 } }); // text fully covered; images are not
  });
  it('comparableText strips Markdown, whitespace and punctuation symmetrically', () => {
    expect(comparableText('## 标题\n\n- 甲 [链接](https://x-synthetic.com/a)\n\n**粗** *斜* `c` [image: 图一] | a\\|b |')).toBe('标题甲链接粗斜cab');
    expect(comparableText('标题 甲链接，粗斜 c a|b')).toBe('标题甲链接粗斜cab');
    expect(hasContinuationText('  Continue\n reading ')).toBe(true); expect(hasContinuationText('阅 读 全 文')).toBe(true);
    expect(hasContinuationText('readmore')).toBe(false); expect(hasContinuationText('更多研究')).toBe(false);
    expect(declaredBodySegments('第一句话足够长。第二句很长很长很长！短。\n第三行也够长了')).toEqual(['第一句话足够长', '第二句很长很长很长', '短', '第三行也够长了']);
  });
  it('articleToMarkdown counts only substantial paragraphs', async () => {
    const { JSDOM } = await import('jsdom');
    const body = new JSDOM('<div><p>短</p><p>' + 'x'.repeat(50) + '</p><div>裸文本<span>行内</span></div></div>').window.document.body;
    expect(articleToMarkdown(body)).toEqual({ markdown: '短\n\n' + 'x'.repeat(50) + '\n\n裸文本行内', paragraphs: 1, images: 0 });
  });
  it.each([['zh-cn', 'zh-CN'], ['ZH-HANS', 'zh-Hans'], ['zh-hans-cn', 'zh-Hans-CN'], ['en', 'en'], ['en-US', 'en-US'], ['x-klingon', null], ['zh_CN', null], ['', null], [null, null]])(
    'normalizes declared language %s → %s', (input, expected) => { expect(normalizeLanguage(input)).toBe(expected); });
});

describe('source coverage is order- and multiplicity-aware over ALL visible container text', () => {
  const url = 'https://a-synthetic.com/post';
  const disclaimer = '免责声明：本文内容仅供合成测试参考，不构成任何建议。';
  it('a byline inside the article header that Readability removes makes the page partial, not complete', async () => {
    const html = article().replace('<article>', '<article><header><p class="byline">作者：合成作者，发布于二〇二六年九月二十日</p></header>');
    const result = await extractArticleFromHtml(Buffer.from(html), url);
    expect(result.body_text).not.toContain('合成作者');
    expect(result).toMatchObject({ outcome: 'partial', reason: 'container_text_not_covered', checks: { uncovered_container_blocks: 1, container_blocks: 8 } });
  });
  it('an aside inside the article that Readability prunes as a sidebar makes the page partial', async () => {
    const html = article({ extra: '<aside class="sidebar"><p>编者注：本段为合成侧栏说明，是正文之外的补充解释文字，读者应当能看到它。</p></aside>' });
    const result = await extractArticleFromHtml(Buffer.from(html), url);
    expect(result.body_text).not.toContain('编者注');
    expect(result).toMatchObject({ outcome: 'partial', reason: 'container_text_not_covered' });
  });
  it('a disclaimer repeated in a pruned footer must appear twice: one copy is not full coverage', async () => {
    const html = article({ extra: `<p>${disclaimer}</p><footer class="share social"><p>${disclaimer}</p></footer>` });
    const result = await extractArticleFromHtml(Buffer.from(html), url);
    expect(result.body_text.split(disclaimer).length - 1).toBe(1);
    expect(result).toMatchObject({ outcome: 'partial', reason: 'container_text_not_covered', checks: { uncovered_container_blocks: 1 } });
    // Same page with the footer copy kept as body text is covered in both directions.
    const kept = article({ extra: `<p>${disclaimer}</p><p>${disclaimer}</p>` });
    expect(await extractArticleFromHtml(Buffer.from(kept), url)).toMatchObject({ outcome: 'complete', checks: { uncovered_container_blocks: 0, extracted_blocks_outside_container: 0 } });
  });
  it('a short pruned block whose text also occurs inside a longer paragraph is still uncovered', async () => {
    // Every synthetic paragraph contains 方法论; a plain substring check would call this complete.
    const trailing = article({ extra: '<div class="social share"><span>方法论</span></div>' });
    expect(await extractArticleFromHtml(Buffer.from(trailing), url)).toMatchObject({ outcome: 'partial', reason: 'container_text_not_covered' });
    const leading = article().replace('<h1>', '<div class="social share"><span>方法论</span></div><h1>');
    expect(await extractArticleFromHtml(Buffer.from(leading), url)).toMatchObject({ outcome: 'partial', reason: 'container_text_not_covered' });
  });
  it('containerEvidence keeps header/aside/footer/nav/button text and single characters; only non-content and unrendered subtrees are skipped', async () => {
    const { JSDOM } = await import('jsdom');
    const doc = new JSDOM('<article><header><p>ab</p></header><aside><p>cd</p></aside><footer>ef</footer><nav>gh</nav><p><button>ij</button></p><form>kl</form>'
      + '<script>mn</script><style>.op{}</style><template>qr</template><noscript>st</noscript><svg><text>uv</text></svg><select><option>wx</option></select><textarea>yz</textarea>'
      + '<div hidden>h1</div><div style="display:none">h2</div><div style="color:red; visibility: hidden">h3</div><span aria-hidden="true">vis</span><p>不</p><p>0</p><div>a<p>b</p>c</div></article>').window.document;
    const evidence = containerEvidence(doc.querySelector('article'));
    expect(evidence.blocks).toEqual(['ab', 'cd', 'ef', 'gh', 'ij', 'kl', 'vis', '不', '0', 'a', 'b', 'c']);
    expect(evidence.images).toBe(1); // the svg is drawn content, counted as an image
  });
  it('sequenceCoverage: merging is fine; reordering, dropped duplicates, substring-only and dropped single characters are not', () => {
    expect(sequenceCoverage(['ab', 'cd'], 'abcd')).toBe(0);
    expect(sequenceCoverage(['ab', 'cd'], 'cdab')).toBe(1);
    expect(sequenceCoverage(['xy', 'axyb'], 'axyb')).toBe(1);
    expect(sequenceCoverage(['axyb', 'xy'], 'axyb')).toBe(1);
    expect(sequenceCoverage(['dup', 'body', 'dup'], 'dupbody')).toBe(1);
    expect(sequenceCoverage(['dup', 'body', 'dup'], 'dupbodydup')).toBe(0);
    expect(coverageReport(['不', 'body'], ['body']).uncovered_container_blocks).toBe(1);
    expect(coverageReport(['', 'body'], ['body', ''])).toEqual({ uncovered_container_blocks: 0, extracted_blocks_outside_container: 0 });
  });
  it('title preservation stands in for exactly one pruned title block and never for a present one', () => {
    expect(coverageReport(['UniqueTitle', 'RestOfTheArticle'], ['RestOfTheArticle'], 'UniqueTitle').uncovered_container_blocks).toBe(0);
    expect(coverageReport(['UniqueTitle', 'RestOfTheArticle'], ['UniqueTitle', 'RestOfTheArticle'], 'UniqueTitle')).toEqual({ uncovered_container_blocks: 0, extracted_blocks_outside_container: 0 });
    expect(coverageReport(['UniqueTitle', 'RestOfTheArticle', 'UniqueTitle'], ['RestOfTheArticle'], 'UniqueTitle').uncovered_container_blocks).toBe(1);
    // Extraction kept one title block: the second source title block is a real omission, not a preserved title.
    expect(coverageReport(['UniqueTitle', 'RestOfTheArticle', 'UniqueTitle'], ['UniqueTitle', 'RestOfTheArticle'], 'UniqueTitle').uncovered_container_blocks).toBe(1);
    expect(coverageReport(['UniqueTitle', 'RestOfTheArticle'], ['RestOfTheArticle'], 'Other').uncovered_container_blocks).toBe(1);
    expect(coverageReport(['RestOfTheArticle'], ['UniqueTitle', 'RestOfTheArticle'], 'UniqueTitle').extracted_blocks_outside_container).toBe(1);
  });
});

describe('extractPublicArticle result contract', () => {
  it('produces the pinned result shape for a complete page and a blocked channel', async () => {
    const lookup = lookupFor({ 'a-synthetic.com': ['203.0.114.1'] });
    const transport = createStaticTransport({ 'https://a-synthetic.com/post': { body: article() } });
    const result = await extractPublicArticle('https://a-synthetic.com/post', { lookup, transport });
    expect(result).toMatchObject({ extractor_version: EXTRACTOR_VERSION, outcome: 'complete', reason_code: null, format: 'markdown',
      language: 'zh-CN', domain: null, article_format: 'longform', original_title: '合成长文标题' });
    expect(result.body_hash).toBe(hashText(result.body_text));
    expect(result.source_metadata).toMatchObject({ final_url: 'https://a-synthetic.com/post', redirect_count: 0, http_status: 200 });
    expect(result.source_metadata).not.toHaveProperty('content_kind'); expect(result.source_metadata).not.toHaveProperty('article_format');
    const blocked = await extractPublicArticle('https://mp.weixin.qq.com/s/abc', { lookup, transport });
    expect(blocked).toMatchObject({ outcome: 'blocked', reason_code: 'protected_channel:wechat', body_text: '', body_hash: hashText(''), language: null, domain: null });
    expect(blocked).not.toHaveProperty('article_format');
    expect(blocked.source_metadata).toMatchObject({ final_url: null, http_status: null, protected_channel: 'wechat' });
    expect(JSON.stringify(blocked)).not.toContain('mp.weixin.qq.com/s/abc'); // only a hash of the requested URL is recorded pre-fetch
  });
  it('never infers a domain and keeps transient failures retryable', async () => {
    const lookup = lookupFor({ 'a-synthetic.com': ['203.0.114.1'] });
    const transport = createStaticTransport({ 'https://a-synthetic.com/down': { status: 503 } });
    await expect(extractPublicArticle('https://a-synthetic.com/down', { lookup, transport })).rejects.toBeInstanceOf(ExtractionTransientError);
    const partial = await extractPublicArticle('https://a-synthetic.com/pay', { lookup, transport: createStaticTransport({ 'https://a-synthetic.com/pay': { body: article({ extra: '<div id="paywall"></div>' }) } }) });
    expect(partial).toMatchObject({ outcome: 'partial', reason_code: 'paywall_markup', domain: null }); expect(partial).not.toHaveProperty('article_format');
  });
});


describe('declared full body preserves order, multiplicity and single-character content', () => {
  it.each(['duplicate', 'reordered', 'missing single character'])('%s in JSON-LD cannot be silently lost while claiming complete', async kind => {
    const original = Array.from({ length: 6 }, (_, i) => paragraph(i + 1));
    const declared = kind === 'duplicate' ? [...original, original[0]].join('\n')
      : kind === 'reordered' ? [...original].reverse().join('\n') : original.join('\n') + '\n不。';
    const head = '<script type="application/ld+json">' + JSON.stringify({ '@type': 'Article', articleBody: declared }) + '</script>';
    const result = await extractArticleFromHtml(Buffer.from(article({ head })), 'https://a-synthetic.com/post');
    expect(result).toMatchObject({ outcome: 'partial', reason: 'declared_body_not_covered' });
    expect(result.checks.uncovered_declared_segments).toBeGreaterThan(0);
  });
});

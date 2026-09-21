import { selectPublicSource } from './public-source-adapters.js';
// Bounded HTTPS public-page fetch and article extraction for the trusted
// extraction worker. This module never reads env, cookies, browser state or
// credentials, never follows a redirect without revalidating it, and never
// truncates silently. It is deliberately not the old generic extract.js.
import { createHash } from 'node:crypto';
import { lookup as defaultLookup } from 'node:dns';
import https from 'node:https';
import { isIP } from 'node:net';
import zlib from 'node:zlib';
import { PARSER_ISOLATION, runIsolatedParse } from './public-extractor-isolation.js';

export const EXTRACTOR_VERSION = 'public-web-extractor-v1';

export const LIMITS = Object.freeze({
  maxRedirects: 3,
  dnsTimeoutMs: 5000,
  connectTimeoutMs: 5000,
  headersTimeoutMs: 10000,
  bodyTimeoutMs: 15000,
  maxWireBytes: 4 * 1024 * 1024, // compressed/raw bytes read from the socket
  maxHtmlBytes: 4 * 1024 * 1024, // decompressed HTML handed to the parser
  maxBodyBytes: 2 * 1024 * 1024, // published text (matches the capture/DB cap)
  maxUrlLength: 8192,
  minArticleChars: 200,
  longformChars: 1000,
  longformParagraphs: 4,
});

/** Channels that need an authorized, first-party access path this worker does not have. */
export const PROTECTED_CHANNELS = Object.freeze([
  { channel: 'wechat', hosts: ['mp.weixin.qq.com', 'weixin.qq.com'] },
  { channel: 'xiaohongshu', hosts: ['xiaohongshu.com', 'xhslink.com', 'xhslink.cn'] },
  { channel: 'xiaoyuzhou', hosts: ['xiaoyuzhoufm.com'] },
]);

const RESERVED_SUFFIXES = ['localhost', 'local', 'internal', 'intranet', 'lan', 'home', 'corp', 'private',
  'localdomain', 'arpa', 'onion', 'test', 'example', 'invalid', 'svc'];
const METADATA_HOSTS = new Set(['metadata', 'metadata.google.internal', 'instance-data', 'kubernetes.default']);

export const hashText = text => createHash('sha256').update(text, 'utf8').digest('hex');

/** Retryable transport-level failure; carries a fixed code, never a message with page content. */
export class ExtractionTransientError extends Error {
  constructor(code) { super(code); this.name = 'ExtractionTransientError'; this.code = code; }
}

// ── Address classification ────────────────────────────────────────────────
function parseIPv4(text) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (!m) return null;
  const octets = m.slice(1).map(Number);
  return octets.every(o => o <= 255) ? octets : null;
}

function classifyIPv4(o) {
  const [a, b, c] = o;
  if (a === 0) return 'this_network';
  if (a === 10) return 'private';
  if (a === 100 && b >= 64 && b <= 127) return 'shared_cgnat';
  if (a === 127) return 'loopback';
  if (a === 169 && b === 254) return 'link_local';
  if (a === 172 && b >= 16 && b <= 31) return 'private';
  if (a === 192 && b === 0 && c === 0) return 'ietf_protocol';
  if (a === 192 && b === 0 && c === 2) return 'documentation';
  if (a === 192 && b === 88 && c === 99) return '6to4_relay';
  if (a === 192 && b === 168) return 'private';
  if (a === 198 && (b === 18 || b === 19)) return 'benchmark';
  if (a === 198 && b === 51 && c === 100) return 'documentation';
  if (a === 203 && b === 0 && c === 113) return 'documentation';
  if (a >= 224 && a <= 239) return 'multicast';
  if (a >= 240) return 'reserved';
  return null;
}

/** Expand an IPv6 textual address into eight 16-bit groups, or null. */
export function parseIPv6(text) {
  let value = String(text).trim();
  if (value.startsWith('[') && value.endsWith(']')) value = value.slice(1, -1);
  const zone = value.indexOf('%');
  if (zone !== -1) value = value.slice(0, zone);
  if (!/^[0-9a-fA-F:.]+$/.test(value) || value.split('::').length > 2) return null;
  let tail = [];
  const lastColon = value.lastIndexOf(':');
  if (value.includes('.')) {
    const v4 = parseIPv4(value.slice(lastColon + 1));
    if (!v4) return null;
    tail = [(v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]];
    value = value.slice(0, lastColon + 1) + '0:0';
  }
  const [head, rest] = value.split('::');
  const parse = part => (part === '' ? [] : part.split(':').map(g => (/^[0-9a-fA-F]{1,4}$/.test(g) ? parseInt(g, 16) : NaN)));
  const left = parse(head); const right = rest === undefined ? [] : parse(rest);
  if ([...left, ...right].some(Number.isNaN)) return null;
  const missing = 8 - left.length - right.length;
  if (rest === undefined ? missing !== 0 : missing < 1) return null;
  const groups = [...left, ...Array(rest === undefined ? 0 : missing).fill(0), ...right];
  if (groups.length !== 8) return null;
  if (tail.length) { groups[6] = tail[0]; groups[7] = tail[1]; }
  return groups;
}

function classifyIPv6(g) {
  const embedded = () => classifyIPv4([g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255]) ?? 'embedded_ipv4';
  if (g.every(x => x === 0)) return 'unspecified';
  if (g.slice(0, 7).every(x => x === 0) && g[7] === 1) return 'loopback';
  if (g.slice(0, 5).every(x => x === 0) && g[5] === 0xffff) return `ipv4_mapped:${embedded()}`; // ::ffff:a.b.c.d
  if (g.slice(0, 6).every(x => x === 0)) return 'ipv4_compatible';
  if (g[0] === 0x64 && g[1] === 0xff9b) return `nat64:${embedded()}`;
  if ((g[0] & 0xfe00) === 0xfc00) return 'unique_local';
  if ((g[0] & 0xffc0) === 0xfe80) return 'link_local';
  if ((g[0] & 0xffc0) === 0xfec0) return 'site_local';
  if ((g[0] & 0xff00) === 0xff00) return 'multicast';
  if (g[0] === 0x100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return 'discard';
  if (g[0] === 0x2002) return `6to4:${classifyIPv4([g[1] >> 8, g[1] & 255, g[2] >> 8, g[2] & 255]) ?? 'embedded_ipv4'}`;
  // IANA special-purpose block 2001::/23 (Teredo, benchmarking, ORCHID/ORCHIDv2,
  // AMT, AS112 and future assignments) is rejected wholesale; no exception is
  // known to be needed for fetching public articles.
  if (g[0] === 0x2001 && (g[1] & 0xfe00) === 0) return 'special_purpose';
  if (g[0] === 0x2001 && g[1] === 0xdb8) return 'documentation';
  if ((g[0] & 0xfff0) === 0x3ff0) return 'documentation';
  if ((g[0] & 0xe000) !== 0x2000) return 'non_global_unicast';
  return null;
}

/** Returns { global:true } for globally routable unicast, otherwise { global:false, reason }. */
export function classifyAddress(address) {
  const text = String(address ?? '').trim();
  const v4 = parseIPv4(text);
  if (v4) { const reason = classifyIPv4(v4); return reason ? { global: false, reason } : { global: true }; }
  const v6 = parseIPv6(text);
  if (v6) { const reason = classifyIPv6(v6); return reason ? { global: false, reason } : { global: true }; }
  return { global: false, reason: 'unparseable_address' };
}

// ── URL policy ─────────────────────────────────────────────────────────────
export function protectedChannel(hostname) {
  const host = String(hostname ?? '').toLowerCase().replace(/\.$/, '');
  for (const entry of PROTECTED_CHANNELS) {
    if (entry.hosts.some(h => host === h || host.endsWith('.' + h))) return entry.channel;
  }
  return null;
}

/** Strict public HTTPS URL policy. Returns { ok:true, url } or { ok:false, reason }. */
export function validatePublicUrl(input) {
  if (typeof input !== 'string' || input.length > LIMITS.maxUrlLength) return { ok: false, reason: 'url_too_long_or_invalid' };
  let url;
  try { url = new URL(input); } catch { return { ok: false, reason: 'invalid_url' }; }
  if (url.protocol !== 'https:') return { ok: false, reason: 'scheme_not_https' };
  if (url.username || url.password) return { ok: false, reason: 'credentials_in_url' };
  if (url.port !== '') return { ok: false, reason: 'nonstandard_port' };
  const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!hostname || hostname.startsWith('[') || isIP(hostname)) return { ok: false, reason: 'ip_literal_host' };
  if (hostname.length > 253 || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(hostname)) return { ok: false, reason: 'hostname_invalid' };
  const labels = hostname.split('.');
  if (METADATA_HOSTS.has(hostname) || RESERVED_SUFFIXES.includes(labels.at(-1))) return { ok: false, reason: 'hostname_reserved' };
  if (hostname.startsWith('metadata.') || hostname.startsWith('instance-data.')) return { ok: false, reason: 'hostname_reserved' };
  url.hash = ''; url.hostname = hostname;
  return { ok: true, url };
}

/**
 * Resolve every address for a hostname and refuse the host unless all of
 * them are globally routable. The returned address is the ONLY address the
 * transport may connect to, closing the DNS-rebinding window between check and use.
 */
export async function resolvePinnedAddress(hostname, lookup = defaultLookup, limits = LIMITS) {
  let records;
  try {
    records = await new Promise((resolve, reject) => {
      // Bounded: a stuck resolver must not hold a worker slot open. A late
      // callback after the deadline is ignored (the promise is already settled).
      let done = false;
      const timer = setTimeout(() => { if (!done) { done = true; reject(new ExtractionTransientError('dns_timeout')); } }, limits.dnsTimeoutMs);
      const settle = (error, result) => { if (done) return; done = true; clearTimeout(timer); error ? reject(error) : resolve(result); };
      try { lookup(hostname, { all: true, verbatim: true }, settle); } catch (error) { settle(error); }
    });
  } catch (error) {
    if (error instanceof ExtractionTransientError) throw error;
    if (error && ['ENOTFOUND', 'ENODATA', 'ESERVFAIL', 'EBADNAME'].includes(error.code)) return { ok: false, reason: 'dns_not_found' };
    throw new ExtractionTransientError('dns_failed');
  }
  if (!Array.isArray(records) || records.length === 0) return { ok: false, reason: 'dns_not_found' };
  for (const record of records) {
    if (!record || typeof record.address !== 'string' || !isIP(record.address)) return { ok: false, reason: 'dns_invalid_record' };
    const verdict = classifyAddress(record.address);
    if (!verdict.global) return { ok: false, reason: 'address_not_global' };
  }
  const chosen = records[0];
  return { ok: true, address: chosen.address, family: isIP(chosen.address), addresses: records.map(r => r.address) };
}

// ── Transport ──────────────────────────────────────────────────────────────
const REQUEST_HEADERS = Object.freeze({
  'User-Agent': 'OSBORN-PA-KnowledgeExtractor/1 (public article fetch; no login)',
  Accept: 'text/html,application/xhtml+xml;q=0.9',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.5',
  'Accept-Encoding': 'gzip, deflate, br',
});

function decoderFor(encoding) {
  const value = String(encoding ?? '').trim().toLowerCase();
  if (value === '' || value === 'identity') return null;
  if (value === 'gzip' || value === 'x-gzip') return zlib.createGunzip();
  if (value === 'deflate') return zlib.createInflate();
  if (value === 'br') return zlib.createBrotliDecompress();
  return undefined; // unsupported: caller reports it, never guesses
}

/**
 * Build a transport bound to node:https (or an injected compatible request
 * function). The connection is pinned: the socket's lookup returns exactly the
 * pre-validated address, while TLS SNI/certificate checks use the hostname.
 */
export function createHttpsTransport({ request = https.request, limits = LIMITS } = {}) {
  return function transport({ url, hostname, address, family }) {
    return new Promise((resolve, reject) => {
      // Timers and stream handles are declared before any request is built so
      // every terminal path (including a synchronous request() throw) can run
      // the same teardown without touching an uninitialized binding.
      let settled = false; let connectTimer; let headersTimer; let bodyTimer; let req; let response; let decoder;
      const destroy = handle => { try { if (handle && !handle.destroyed && typeof handle.destroy === 'function') handle.destroy(); } catch { /* already torn down */ } };
      const teardown = () => { destroy(response); destroy(decoder); destroy(req); };
      const finish = (fn, value, keepAlive = false) => {
        if (settled) return;
        settled = true; clearTimeout(connectTimer); clearTimeout(headersTimer); clearTimeout(bodyTimer);
        if (!keepAlive) teardown();
        fn(value);
      };
      const fail = code => finish(reject, new ExtractionTransientError(code));
      const options = {
        protocol: 'https:', host: hostname, servername: hostname, port: 443, method: 'GET',
        path: url.pathname + url.search, headers: { ...REQUEST_HEADERS, Host: hostname },
        agent: false, rejectUnauthorized: true, timeout: limits.headersTimeoutMs,
        // Node calls lookup with {all:true} when autoSelectFamily is enabled.
        lookup: (_host, lookupOptions, callback) => {
          if (lookupOptions && lookupOptions.all) callback(null, [{ address, family }]);
          else callback(null, address, family);
        },
      };
      try { req = request(options); } catch { return fail('request_failed'); }
      connectTimer = setTimeout(() => fail('connect_timeout'), limits.connectTimeoutMs);
      // Absolute header deadline, unaffected by a slow stream of socket bytes.
      headersTimer = setTimeout(() => fail('headers_timeout'), limits.headersTimeoutMs);
      req.on('socket', socket => { if (socket && typeof socket.once === 'function') socket.once('connect', () => clearTimeout(connectTimer)); });
      req.on('timeout', () => fail('headers_timeout'));
      req.on('error', () => fail('request_failed'));
      req.on('response', incoming => {
        response = incoming;
        clearTimeout(connectTimer); clearTimeout(headersTimer);
        const status = Number(response.statusCode);
        const headers = response.headers || {};
        decoder = decoderFor(headers['content-encoding']);
        if (decoder === undefined) {
          // Not drained in the background: the socket is torn down immediately.
          decoder = null;
          return finish(resolve, { status, headers, body: null, reason: 'unsupported_content_encoding' });
        }
        const chunks = []; let wire = 0; let total = 0; let stopped = false;
        bodyTimer = setTimeout(() => fail('body_timeout'), limits.bodyTimeoutMs);
        const stop = reason => { stopped = true; finish(resolve, { status, headers, body: null, reason }); };
        response.on('data', chunk => {
          wire += chunk.length;
          if (wire > limits.maxWireBytes) stop('oversize');
        });
        const sink = decoder ? response.pipe(decoder) : response;
        sink.on('data', chunk => {
          if (stopped) return;
          total += chunk.length;
          if (total > limits.maxHtmlBytes) return stop('oversize');
          chunks.push(chunk);
        });
        sink.on('error', () => { if (!stopped) stop('decode_failed'); });
        sink.on('end', () => { if (!stopped) finish(resolve, { status, headers, body: Buffer.concat(chunks), reason: null }); });
        response.on('error', () => { if (!stopped) fail('body_failed'); });
        response.on('aborted', () => { if (!stopped) fail('body_failed'); });
      });
      req.end();
    });
  };
}

/**
 * Fetch a public page with redirect revalidation. Every hop: strict URL policy,
 * protected-channel check, fresh DNS resolution with global-only addresses,
 * and a pinned connection. No cookies or headers from a previous hop are sent.
 * Returns { ok:true, status, url, body, redirects } or { ok:false, outcome, reason }.
 * Throws ExtractionTransientError for retryable network failures.
 */
export async function fetchPublicPage(input, { lookup = defaultLookup, transport = createHttpsTransport(), limits = LIMITS } = {}) {
  let current = input; let redirects = 0;
  for (;;) {
    const policy = validatePublicUrl(current);
    if (!policy.ok) return { ok: false, outcome: 'blocked', reason: (redirects ? 'redirect_rejected:' : 'unsupported_url:') + policy.reason, redirects };
    const url = policy.url;
    const channel = protectedChannel(url.hostname);
    if (channel) return { ok: false, outcome: 'blocked', reason: 'protected_channel:' + channel, redirects, channel };
    const resolved = await resolvePinnedAddress(url.hostname, lookup, limits);
    if (!resolved.ok) return { ok: false, outcome: resolved.reason === 'dns_not_found' ? 'failed' : 'blocked', reason: resolved.reason, redirects };
    const response = await transport({ url, hostname: url.hostname, address: resolved.address, family: resolved.family });
    const status = response.status; const headers = response.headers || {};
    if ([301, 302, 303, 307, 308].includes(status)) {
      const location = headers.location;
      if (typeof location !== 'string' || !location) return { ok: false, outcome: 'failed', reason: 'redirect_without_location', redirects };
      if (redirects >= limits.maxRedirects) return { ok: false, outcome: 'blocked', reason: 'too_many_redirects', redirects };
      let next;
      try { next = new URL(location, url).href; } catch { return { ok: false, outcome: 'blocked', reason: 'redirect_rejected:invalid_url', redirects }; }
      redirects += 1; current = next; continue;
    }
    if (status === 200) {
      if (response.reason) return { ok: false, outcome: response.reason === 'oversize' ? 'blocked' : 'failed', reason: response.reason, redirects };
      const type = String(headers['content-type'] ?? '').toLowerCase();
      if (!/^(text\/html|application\/xhtml\+xml)\b/.test(type)) return { ok: false, outcome: 'failed', reason: 'unsupported_content_type', redirects };
      return { ok: true, status, url: url.href, body: response.body, redirects, contentType: type };
    }
    if ([401, 403, 407, 451].includes(status)) return { ok: false, outcome: 'blocked', reason: 'access_denied:' + status, redirects };
    if ([404, 410].includes(status)) return { ok: false, outcome: 'failed', reason: 'not_found:' + status, redirects };
    if (status === 429 || status === 408 || (status >= 500 && status <= 599)) throw new ExtractionTransientError('http_' + status);
    return { ok: false, outcome: 'failed', reason: 'http_' + status, redirects };
  }
}

// ── HTML → verified article ────────────────────────────────────────────────
export function normalizeLanguage(value) {
  const m = /^([a-z]{2,3})(?:-([a-z]{4}))?(?:-([a-z]{2}))?$/i.exec(String(value ?? '').trim());
  if (!m) return null;
  const script = m[2] ? '-' + m[2][0].toUpperCase() + m[2].slice(1).toLowerCase() : '';
  const region = m[3] ? '-' + m[3].toUpperCase() : '';
  return m[1].toLowerCase() + script + region;
}

// Two forms: spaced English markers on whitespace-normalized text, and CJK
// markers on whitespace-stripped text. Both are tested against every candidate.
const CONTINUATION_SPACED = /\b(continue reading|read more|read the full|show more|next page|view full|load more|full article)\b/i;
const CONTINUATION_COMPACT = /(下一页|下页|继续阅读|阅读全文|展开全文|查看全文|查看更多|全文阅读|阅读更多|加载更多|展开更多|剩余[0-9]+%)/;
const PAYWALL_SELECTOR = '[class*="paywall" i],[id*="paywall" i],[class*="regwall" i],[id*="regwall" i],[class*="subscribe-wall" i],[class*="metered" i],[data-paywall]';
const PAGINATION_SELECTOR = 'a[rel="next"],link[rel="next"],[class*="pagination" i],[class*="pager" i],[class*="page-nav" i],[class*="load-more" i],[class*="read-more" i]';
// Only genuinely non-content subtrees are excluded from source coverage: code,
// styles, inert templates, drawn/embedded media (counted separately as media)
// and form-control values. Text inside header/aside/footer/nav/button/form of
// the SELECTED container is visible page text and must be covered, otherwise a
// dropped byline, editor's note, disclaimer or caption would go unnoticed.
const NON_CONTENT_TAGS = new Set(['script', 'style', 'noscript', 'template', 'svg', 'canvas', 'iframe', 'object', 'embed', 'video', 'audio',
  'picture', 'source', 'track', 'input', 'select', 'option', 'optgroup', 'datalist', 'textarea']);
const CONTINUATION_TAGS = 'a,button,[role="button"],[class*="more" i],[class*="next" i],[class*="expand" i]';

export function hasContinuationText(text) {
  const spaced = String(text ?? '').replace(/\s+/g, ' ').trim();
  return CONTINUATION_SPACED.test(spaced) || CONTINUATION_COMPACT.test(spaced.replace(/\s/g, ''));
}

/**
 * Comparison alphabet for coverage checks: whitespace, Markdown syntax and
 * punctuation are removed from BOTH sides so Markdown inflation or punctuation
 * differences can neither hide a missing paragraph nor create a false gap.
 * Image placeholders are removed because they are not original text.
 */
export function comparableText(text) {
  return String(text ?? '')
    .replace(/\[image:[^\]]*\]/g, '')
    .replace(/\]\((?:https?:\/\/[^)\s]*)\)/g, ']') // [label](url) -> [label]
    .replace(/[\s\p{P}\p{S}]/gu, '');
}

/**
 * The explicit single article container required for a positive completeness
 * claim: exactly one top-level <article>, else exactly one <main>, else exactly
 * one [itemprop=articleBody]. Anything else has no container (never complete).
 */
export function findArticleContainer(doc) {
  const topLevel = selector => [...doc.querySelectorAll(selector)].filter(node => !node.parentElement?.closest(selector));
  const articles = topLevel('article');
  if (articles.length === 1) return { kind: 'article', node: articles[0] };
  if (articles.length > 1) return { kind: null, node: null, reason: 'multiple_article_containers' };
  const mains = topLevel('main');
  if (mains.length === 1) return { kind: 'main', node: mains[0] };
  const bodies = topLevel('[itemprop="articleBody"]');
  if (bodies.length === 1) return { kind: 'itemprop', node: bodies[0] };
  return { kind: null, node: null, reason: 'no_explicit_article_container' };
}

const INLINE_HIDDEN = /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:;|$|!)/i;

/** Non-content or not rendered at all. aria-hidden text is still visible on screen, so it is NOT skipped. */
function isSkipped(element) {
  for (let node = element; node && node.nodeType === 1; node = node.parentElement) {
    if (NON_CONTENT_TAGS.has(node.tagName.toLowerCase())) return true;
    if (node.hasAttribute('hidden') || INLINE_HIDDEN.test(node.getAttribute('style') || '')) return true;
  }
  return false;
}

// Block boundaries for source evidence: the Markdown block set plus table
// structure, so a source block never spans more than one rendered block.
const SOURCE_BLOCK_TAGS = new Set(['tr', 'td', 'th', 'caption', 'thead', 'tbody', 'tfoot', 'form', 'fieldset', 'address']);

/**
 * Text blocks (in document order) and media of the source container, before
 * any Readability pruning. A new block starts whenever the nearest block-level
 * ancestor changes, so `<div>a<p>b</p>c</div>` yields [a, b, c] like the
 * rendered page, and the sequence can be compared order- and multiplicity-aware.
 */
export function containerEvidence(container) {
  const doc = container.ownerDocument;
  const walker = doc.createTreeWalker(container, 4); // NodeFilter.SHOW_TEXT
  const blocks = []; let currentBlock = null; let current = '';
  const flush = () => { if (current) blocks.push(current); current = ''; };
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!parent || isSkipped(parent)) continue;
    const text = comparableText(node.nodeValue);
    if (!text) continue;
    let block = parent;
    while (block !== container && block.parentElement) {
      const tag = block.tagName.toLowerCase();
      if (BLOCK_TAGS.has(tag) || SOURCE_BLOCK_TAGS.has(tag)) break;
      block = block.parentElement;
    }
    if (block !== currentBlock) { flush(); currentBlock = block; }
    current += text;
  }
  flush();
  const media = [...container.querySelectorAll('img,picture,video,audio,iframe,object,embed,canvas,svg')].filter(node => !isSkipped(node.parentElement) || ['video', 'audio', 'iframe', 'object', 'embed', 'picture'].includes(node.tagName.toLowerCase()));
  const images = media.filter(node => ['img', 'picture', 'svg', 'canvas'].includes(node.tagName.toLowerCase())).length;
  const continuation = [...container.querySelectorAll(CONTINUATION_TAGS)].some(node => hasContinuationText(node.textContent))
    || Boolean(container.querySelector(PAGINATION_SELECTOR));
  return { blocks, images, media: media.length - images, continuation, text: blocks.join('') };
}

/**
 * Order- and multiplicity-aware sequence coverage: every block of `needles`
 * must appear in `haystack` at or after the position where the previous block
 * ended. Merging adjacent blocks is allowed (they are adjacent in the haystack);
 * reordering, dropping one copy of a repeated block, or dropping a short block
 * whose text also happens to occur inside a longer block all count as uncovered.
 * At most ONE missing block exactly equal to `preserved` (the extracted title,
 * kept verbatim in original_title) counts as covered without consuming haystack.
 */
export function sequenceCoverage(needles, haystack, preserved = '') {
  let cursor = 0; let uncovered = 0; let preservedUsed = false;
  for (const block of needles) {
    const at = haystack.indexOf(block, cursor);
    if (at !== -1) { cursor = at + block.length; continue; }
    // The title is preserved exactly once, and only stands in for a title block
    // that was actually pruned (the title occurs nowhere in the extracted text);
    // when the extraction kept a title block, every other title-like block must
    // be present itself.
    if (preserved && !preservedUsed && block === preserved && !haystack.includes(preserved)) { preservedUsed = true; continue; }
    uncovered += 1;
  }
  return uncovered;
}

/**
 * Both directions of the text coverage check between the source container and
 * the extracted Markdown, on the comparable alphabet. Both inputs are the full
 * ordered block sequences: every non-empty comparable block participates (a
 * standalone 不 or 0 is content), and the haystack is the concatenation of ALL
 * blocks so a merged neighbour is still found.
 */
export function coverageReport(sourceBlocks, extractedBlocks, extractedTitle = '') {
  const title = comparableText(extractedTitle);
  const source = sourceBlocks.filter(Boolean); const extracted = extractedBlocks.filter(Boolean);
  const uncovered_container_blocks = sequenceCoverage(source, extracted.join(''), title);
  const extracted_blocks_outside_container = sequenceCoverage(extracted, source.join(''));
  return { uncovered_container_blocks, extracted_blocks_outside_container };
}

/** Segments of a publisher-declared articleBody that must all be present in the extracted text. */
export function declaredBodySegments(articleBody) {
  return String(articleBody ?? '').split(/[\n\r。！？!?]+/).map(comparableText).filter(segment => segment.length > 0);
}

function collectJsonLd(doc) {
  const objects = [];
  for (const script of doc.querySelectorAll('script[type="application/ld+json"]')) {
    let parsed; try { parsed = JSON.parse(script.textContent || ''); } catch { continue; }
    const walk = node => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!node || typeof node !== 'object') return;
      objects.push(node);
      for (const key of ['@graph', 'hasPart', 'mainEntity']) if (node[key]) walk(node[key]);
    };
    walk(parsed);
  }
  return objects;
}

const collapse = text => String(text ?? '').replace(/[ \t\f\v ]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
const inlineText = text => String(text ?? '').replace(/\s+/g, ' ');

function inlineMarkdown(node, counters) {
  let out = '';
  for (const child of node.childNodes) {
    if (child.nodeType === 3) { out += inlineText(child.nodeValue); continue; }
    if (child.nodeType !== 1) continue;
    const tag = child.tagName.toLowerCase();
    if (['script', 'style', 'noscript', 'template', 'iframe', 'object', 'embed', 'svg', 'canvas', 'form', 'button', 'input', 'select', 'textarea'].includes(tag)) continue;
    if (tag === 'br') { out += '\n'; continue; }
    if (tag === 'img') { counters.images += 1; out += `[image: ${inlineText(child.getAttribute('alt') || '').trim() || counters.images}]`; continue; }
    const inner = inlineMarkdown(child, counters);
    if (tag === 'a') {
      const href = child.getAttribute('href') || '';
      out += /^https?:\/\//i.test(href) && !/[()\s]/.test(href) && inner.trim() ? `[${inner.trim()}](${href})` : inner;
    } else if (tag === 'strong' || tag === 'b') out += inner.trim() ? `**${inner.trim()}**` : inner;
    else if (tag === 'em' || tag === 'i') out += inner.trim() ? `*${inner.trim()}*` : inner;
    else if (tag === 'code') out += inner.trim() ? '`' + inner.trim().replace(/`/g, '') + '`' : inner;
    else out += inner;
  }
  return out;
}

const BLOCK_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'blockquote', 'pre', 'hr', 'table', 'figure',
  'div', 'section', 'article', 'main', 'aside', 'header', 'footer', 'nav', 'li', 'dl', 'dt', 'dd', 'figcaption', 'details', 'summary', 'body']);

function blocksOf(node, counters, blocks, depth = 0) {
  const hasBlockChild = [...node.children].some(child => BLOCK_TAGS.has(child.tagName.toLowerCase()));
  if (!hasBlockChild) {
    const text = collapse(inlineMarkdown(node, counters));
    if (text) blocks.push({ kind: 'p', text });
    return;
  }
  for (const child of node.childNodes) {
    if (child.nodeType === 3) { const text = collapse(child.nodeValue); if (text) blocks.push({ kind: 'p', text }); continue; }
    if (child.nodeType !== 1) continue;
    const tag = child.tagName.toLowerCase();
    if (['script', 'style', 'noscript', 'template', 'iframe', 'object', 'embed', 'svg', 'canvas', 'form', 'nav'].includes(tag)) continue;
    if (/^h[1-6]$/.test(tag)) { const text = collapse(inlineMarkdown(child, counters)); if (text) blocks.push({ kind: 'h', level: Number(tag[1]), text }); }
    else if (tag === 'p' || tag === 'figcaption' || tag === 'dt' || tag === 'dd' || tag === 'summary') { const text = collapse(inlineMarkdown(child, counters)); if (text) blocks.push({ kind: 'p', text }); }
    else if (tag === 'ul' || tag === 'ol') {
      let index = 0;
      for (const li of child.children) {
        if (li.tagName.toLowerCase() !== 'li') continue;
        index += 1;
        const nested = []; blocksOf(li, counters, nested, depth + 1);
        const first = nested.shift();
        const text = first ? first.text : '';
        blocks.push({ kind: 'li', text: (tag === 'ol' ? `${index}. ` : '- ') + text.replace(/\n/g, ' '), indent: depth });
        for (const rest of nested) blocks.push({ ...rest, indent: depth + 1 });
      }
    } else if (tag === 'blockquote') { const nested = []; blocksOf(child, counters, nested, depth); for (const b of nested) blocks.push({ ...b, quote: true }); }
    else if (tag === 'pre') { const text = String(child.textContent ?? '').replace(/```/g, "'''").trim(); if (text) blocks.push({ kind: 'pre', text }); }
    else if (tag === 'hr') blocks.push({ kind: 'hr' });
    else if (tag === 'table') {
      for (const row of child.querySelectorAll('tr')) {
        const cells = [...row.children].map(cell => collapse(inlineMarkdown(cell, counters)).replace(/\n/g, ' ').replace(/\|/g, '\\|'));
        if (cells.some(Boolean)) blocks.push({ kind: 'p', text: '| ' + cells.join(' | ') + ' |' });
      }
    } else if (tag === 'img') { counters.images += 1; blocks.push({ kind: 'p', text: `[image: ${inlineText(child.getAttribute('alt') || '').trim() || counters.images}]` }); }
    else blocksOf(child, counters, blocks, depth);
  }
}

/** Convert an article DOM fragment to plain, non-executable Markdown text. */
export function articleToMarkdown(root) {
  const counters = { images: 0 }; const blocks = [];
  blocksOf(root, counters, blocks);
  const lines = blocks.map(block => {
    let text;
    if (block.kind === 'h') text = '#'.repeat(block.level) + ' ' + block.text.replace(/\n/g, ' ');
    else if (block.kind === 'pre') text = '```\n' + block.text + '\n```';
    else if (block.kind === 'hr') text = '---';
    else if (block.kind === 'li') text = '  '.repeat(block.indent || 0) + block.text;
    else text = block.text;
    if (block.quote) text = text.split('\n').map(line => '> ' + line).join('\n');
    return text;
  });
  const markdown = lines.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
  const paragraphs = blocks.filter(block => block.kind === 'p' && !block.quote && block.text.length >= 40).length;
  return { markdown, paragraphs, images: counters.images };
}

/**
 * Encoding precedence follows the HTML sniffing algorithm (BOM, then the HTTP
 * charset, then the first 1024 bytes of <meta>). Only when none of them declares
 * an encoding is UTF-8 assumed instead of the legacy windows-1252 default.
 */
export function resolveContentType(bytes, headerContentType) {
  const header = String(headerContentType ?? '');
  const charset = /;\s*charset\s*=\s*"?([A-Za-z0-9._-]+)"?/i.exec(header)?.[1];
  if (charset) return `text/html; charset=${charset}`;
  const head = bytes.subarray(0, 1024);
  const hasBom = (head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) || (head[0] === 0xfe && head[1] === 0xff) || (head[0] === 0xff && head[1] === 0xfe);
  const declared = /<meta[^>]*charset\s*=/i.test(head.toString('latin1'));
  return hasBom || declared ? 'text/html' : 'text/html; charset=utf-8';
}

/**
 * Parse fetched HTML and decide the honest extraction outcome.
 *
 * Positive completeness contract. `complete` is asserted ONLY when ALL of the
 * following hold for the full, untruncated document (a fully received HTML
 * document is never by itself evidence of a full article):
 *   1. The page matches a pinned publisher template (currently Go blog, full
 *      main preserved), or has exactly one explicit article container (one top-level
 *      <article>, else one <main>, else one [itemprop=articleBody]).
 *   2. Readability or the pinned template preserves an article with at least two real paragraphs
 *      and at least LIMITS.minArticleChars visible characters.
 *   3. No password login form, no declared (JSON-LD isAccessibleForFree=false)
 *      or marked (paywall/regwall/metered) paywall.
 *   4. No continuation/pagination indicator in the SOURCE container (before
 *      Readability pruning), in the extracted article, or as rel=next.
 *   5. og:type, when present, describes an article/news/blog/post page.
 *   6. Full text coverage in both directions: every text block of the source
 *      container appears in the extracted text, and every extracted block
 *      appears in the container (compared on a whitespace/punctuation/Markdown-
 *      insensitive alphabet, so Markdown syntax cannot inflate coverage).
 *   7. When JSON-LD declares articleBody, every sentence segment of it appears
 *      in the extracted text (not a length ratio).
 *   8. The container has no images or embedded media: a text placeholder is
 *      not the original image, so such pages are truthfully `partial`.
 *   9. The extracted text fits the 2 MiB body cap.
 * Anything ambiguous is `partial` (text kept, reason recorded) or `blocked` /
 * `failed` (no text). Evidence for each check is returned in `checks`.
 * Readability remains a heuristic: this contract proves the extracted text
 * matches the page's own single article container, not the publisher's intent.
 */
export async function extractArticleFromHtml(html, url, { limits = LIMITS, contentType = null } = {}) {
  const { JSDOM, VirtualConsole } = await import('jsdom');
  const { Readability } = await import('@mozilla/readability');
  const bytes = Buffer.isBuffer(html) ? html : Buffer.from(String(html), 'utf8');
  if (bytes.length > limits.maxHtmlBytes) return { outcome: 'blocked', reason: 'oversize', body_text: '', checks: {} };
  const windows = [];
  try {
    return parseDocument(bytes, url, { limits, contentType, JSDOM, VirtualConsole, Readability, windows });
  } finally {
    for (const window of windows) { try { window.close(); } catch { /* already closed */ } }
  }
}

function parseDocument(bytes, url, { limits, contentType, JSDOM, VirtualConsole, Readability, windows }) {
  // No scripts run and no subresources load: jsdom defaults leave both disabled.
  // A listener-less VirtualConsole keeps page-derived parse noise (CSS errors,
  // etc.) out of process logs.
  const parse = (input, type) => { const dom = new JSDOM(input, { url, contentType: type, virtualConsole: new VirtualConsole() }); windows.push(dom.window); return dom.window.document; };
  const doc = parse(bytes, resolveContentType(bytes, contentType));
  const title = collapse(doc.title || '').replace(/\n/g, ' ').slice(0, 1024);
  const language = normalizeLanguage(doc.documentElement.getAttribute('lang'));
  const ogType = (doc.querySelector('meta[property="og:type"]')?.getAttribute('content') || '').trim().toLowerCase().slice(0, 64) || null;
  const jsonLd = collectJsonLd(doc);
  const declaredPaywall = jsonLd.some(o => o.isAccessibleForFree === false || String(o.isAccessibleForFree).toLowerCase() === 'false');
  const declaredSegments = jsonLd.flatMap(o => (typeof o.articleBody === 'string' ? declaredBodySegments(o.articleBody) : []));
  const paywallMarkup = Boolean(doc.querySelector(PAYWALL_SELECTOR));
  const loginForm = Boolean(doc.querySelector('input[type="password"]'));
  const nextLink = Boolean(doc.querySelector('head link[rel="next"]'));
  // Inspect the source container BEFORE Readability prunes anything.
  const adapted = selectPublicSource(doc, url);
  const container = adapted?.matched ? { kind: adapted.kind, node: adapted.evidenceNode } : findArticleContainer(doc);
  const source = container.node ? containerEvidence(container.node) : null;
  // A verified publisher template preserves the whole main without heuristic
  // pruning. Generic sources continue through Readability unchanged.
  const article = adapted?.matched ? { content: adapted.node.outerHTML, title: adapted.title,
    textContent: source.text } : new Readability(doc, { charThreshold: limits.minArticleChars }).parse();
  const checks = { login_form: loginForm, paywall_declared: declaredPaywall, paywall_markup: paywallMarkup, next_link: nextLink, og_type: ogType,
    source_adapter: adapted?.name ?? null, source_template_matched: adapted?.matched ?? null,
    container: container.kind, container_blocks: source?.blocks.length ?? null, container_images: source?.images ?? null,
    container_media: source?.media ?? null, source_continuation: source?.continuation ?? null, declared_body_segments: declaredSegments.length };
  if (!article || !article.content) {
    return { outcome: loginForm ? 'blocked' : 'failed', reason: loginForm ? 'login_required' : 'no_article_found', body_text: '', original_title: title, language, checks };
  }
  const fragment = parse(article.content, 'text/html').body;
  const extractedContinuation = [...fragment.querySelectorAll(CONTINUATION_TAGS)].some(node => hasContinuationText(node.textContent));
  const continuation = nextLink || extractedContinuation || Boolean(source?.continuation);
  const { markdown, paragraphs, images } = articleToMarkdown(fragment);
  // Visible article characters (Readability text), not link targets or markup.
  const chars = String(article.textContent ?? '').replace(/\s/g, '').length;
  const bodyCheck = adapted?.matched ? articleToMarkdown(adapted.articleBody) : null;
  const classificationChars = bodyCheck ? containerEvidence(adapted.articleBody).text.length : chars;
  const classificationParagraphs = bodyCheck ? bodyCheck.paragraphs : paragraphs;
  const readerable = paragraphs >= 2 && chars >= limits.minArticleChars
    && classificationParagraphs >= 2 && classificationChars >= limits.minArticleChars;
  Object.assign(checks, { classification_text_chars: classificationChars, classification_paragraph_count: classificationParagraphs, readerable, continuation, text_chars: chars, paragraph_count: paragraphs, image_count: images });
  if (loginForm && chars < 500) return { outcome: 'blocked', reason: 'login_required', body_text: '', original_title: title, language, checks };
  if (!markdown || chars < limits.minArticleChars) return { outcome: 'failed', reason: 'no_article_found', body_text: '', original_title: title, language, checks };
  if (Buffer.byteLength(markdown, 'utf8') > limits.maxBodyBytes) return { outcome: 'blocked', reason: 'oversize', body_text: '', original_title: title, language, checks };
  const original_title = collapse(article.title || title).replace(/\n/g, ' ').slice(0, 1024);
  const extractedText = comparableText(markdown);
  const extractedBlocks = markdown.split(/\n{2,}/).map(comparableText).filter(Boolean);
  let reason = null;
  if (declaredPaywall) reason = 'paywall_declared';
  else if (paywallMarkup) reason = 'paywall_markup';
  else if (loginForm) reason = 'login_required';
  else if (continuation) reason = 'continuation_detected';
  else if (ogType && !/(article|news|blog|post)/.test(ogType)) reason = 'not_article_page';
  else if (adapted && !adapted.matched) reason = adapted.reason;
  else if (!readerable) reason = 'low_readability_confidence';
  else if (!source) reason = container.reason;
  else {
    // Order- and multiplicity-aware in both directions. Readability drops a
    // heading that duplicates the page title; that title is preserved verbatim
    // in original_title, so exactly that block counts as covered original text.
    const coverage = coverageReport(source.blocks, extractedBlocks, original_title);
    const uncoveredDeclared = sequenceCoverage(declaredSegments, extractedText);
    Object.assign(checks, { ...coverage, uncovered_declared_segments: uncoveredDeclared });
    if (coverage.uncovered_container_blocks) reason = 'container_text_not_covered';
    else if (uncoveredDeclared) reason = 'declared_body_not_covered';
    else if (coverage.extracted_blocks_outside_container) reason = 'extracted_text_outside_container';
    else if (source.images || images) reason = 'images_omitted';
    else if (source.media) reason = 'media_omitted';
  }
  if (reason) return { outcome: 'partial', reason, body_text: markdown, original_title, language, checks };
  const article_format = classificationChars >= limits.longformChars && classificationParagraphs >= limits.longformParagraphs ? 'longform' : 'short';
  return { outcome: 'complete', reason: null, body_text: markdown, original_title, language, article_format, checks };
}

/** How each fixed parser-isolation failure code is published. Anything unknown is `failed`. */
const PARSER_FAILURE_OUTCOMES = Object.freeze({
  parser_resource_exceeded: 'blocked', // the page needs more than the finite heap we allow, like oversize
  parser_timeout: 'failed', parser_error: 'failed', parser_crashed: 'failed', parser_exited: 'failed', parser_result_invalid: 'failed',
});

/**
 * Production parse path: the same contract as extractArticleFromHtml, evaluated
 * in a fresh isolated worker thread (empty env, finite heap/stack, parent-side
 * deadline, validated output). There is deliberately no in-process fallback: if
 * the thread cannot start or dies before it is ready, that is an environment
 * problem and is thrown as a retryable ExtractionTransientError('parser_unavailable')
 * instead of being published as a page result. Page-attributable parser
 * failures (timeout, heap limit, parser exception) are published truthfully
 * as `failed`/`blocked` with a fixed reason code and no text.
 */
export async function extractArticleIsolated(html, url, { limits = LIMITS, contentType = null, isolation = PARSER_ISOLATION } = {}) {
  const bytes = Buffer.isBuffer(html) ? html : Buffer.from(String(html), 'utf8');
  // Bounded input: nothing above the cap is ever handed to a thread.
  if (bytes.length > limits.maxHtmlBytes) return { outcome: 'blocked', reason: 'oversize', body_text: '', checks: {} };
  const run = await runIsolatedParse({ html: bytes, url, contentType, limits }, isolation);
  const parserChecks = { parser_isolated: true, parser_exit_code: run.exitCode };
  if (run.ok) return { ...run.result, checks: { ...run.result.checks, ...parserChecks } };
  if (run.code === 'parser_unavailable') throw new ExtractionTransientError('parser_unavailable');
  return { outcome: PARSER_FAILURE_OUTCOMES[run.code] ?? 'failed', reason: run.code, body_text: '', original_title: '', language: null, checks: parserChecks };
}

/**
 * End-to-end: fetch + extract, producing the exact result shape the
 * knowledge_extract_job_complete RPC validates. Domain is never inferred here;
 * language comes only from the page's declared <html lang>. HTML is always
 * parsed through extractArticleIsolated; `deps.isolation` may tune its limits
 * but cannot select an in-process parser.
 */
export async function extractPublicArticle(input, deps = {}) {
  const fetched_at = new Date().toISOString();
  const base = { extractor_version: EXTRACTOR_VERSION, format: 'markdown', domain: null };
  const finish = (fields, metadata) => ({
    ...base, ...fields, body_hash: hashText(fields.body_text),
    source_metadata: { fetched_at, requested_url_hash: hashText(String(input ?? '')), ...metadata },
  });
  const page = await fetchPublicPage(input, deps);
  if (!page.ok) {
    return finish({ outcome: page.outcome, reason_code: page.reason, body_text: '', language: null, original_title: '' },
      { final_url: null, redirect_count: page.redirects, http_status: null, protected_channel: page.channel ?? null });
  }
  const extracted = await extractArticleIsolated(page.body, page.url, { limits: deps.limits, isolation: deps.isolation, contentType: page.contentType });
  const fields = { outcome: extracted.outcome, reason_code: extracted.reason, body_text: extracted.body_text,
    language: extracted.language ?? null, original_title: extracted.original_title ?? '' };
  if (extracted.outcome === 'complete') fields.article_format = extracted.article_format;
  return finish(fields, { final_url: page.url, redirect_count: page.redirects, http_status: page.status,
    content_type: page.contentType, html_bytes: page.body.length, checks: extracted.checks });
}

/** Test/harness helper: a transport serving in-memory responses without any socket. */
export function createStaticTransport(routes) {
  return async ({ url }) => {
    const entry = typeof routes === 'function' ? routes(url) : routes[url.href];
    if (!entry) return { status: 404, headers: {}, body: Buffer.alloc(0), reason: null };
    const body = entry.body == null ? null : Buffer.isBuffer(entry.body) ? entry.body : Buffer.from(String(entry.body), 'utf8');
    return { status: entry.status ?? 200, headers: { 'content-type': 'text/html; charset=utf-8', ...(entry.headers || {}) }, body, reason: entry.reason ?? null };
  };
}

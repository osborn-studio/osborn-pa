// Read-only registry endpoint (design 2026-10-18-llm-registry-l0 §6): the cross-app provider/model catalog plus the
// owner's confirmed prices for CATALOG models only. No auth, no cookies, nothing secret: providers.json carries
// variable NAMES, models.json carries prices and enabled flags keyed by provider:model. Private (non-catalog) model
// ids the owner configured are never published. The owner configuration is only ever read from the in-memory
// cache (peekConfig); a refresh is kicked in the background so a stalled database can never block this route.
import { createHash } from 'node:crypto';
import providersDoc from '@osborn-pa/llm-registry/data/providers.json' with { type: 'json' };
import modelsDoc from '@osborn-pa/llm-registry/data/models.json' with { type: 'json' };
import { peekConfig as defaultPeek, refreshConfigInBackground as defaultRefresh } from './config.js';

export const RATE_LIMIT_PER_MINUTE = 60;
const FRESH_MS = 30_000;
const CORS = Object.freeze({ 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Allow-Headers': 'If-None-Match', 'Access-Control-Expose-Headers': 'ETag, X-Registry-Owner-Overlay', 'Access-Control-Max-Age': '86400' });
const providersText = JSON.stringify(providersDoc);
const catalog = new Set(Object.entries(modelsDoc.providers).flatMap(([pid, ms]) => Object.keys(ms).map(id => `${pid}:${id}`)));

// Per-IP token bucket, in-process (one per serverless instance; the CDN cache in front does the heavy lifting).
function tokenBucket(now) {
  const buckets = new Map();
  return ip => {
    const t = now();
    let b = buckets.get(ip);
    if (!b) { b = { tokens: RATE_LIMIT_PER_MINUTE, at: t }; buckets.set(ip, b); }
    b.tokens = Math.min(RATE_LIMIT_PER_MINUTE, b.tokens + ((t - b.at) / 60_000) * RATE_LIMIT_PER_MINUTE); b.at = t;
    if (b.tokens < 1) return Math.ceil((1 - b.tokens) / RATE_LIMIT_PER_MINUTE * 60);   // seconds until one token
    b.tokens -= 1;
    if (buckets.size > 10_000) for (const [k, v] of buckets) { if (t - v.at > 120_000) buckets.delete(k); }
    return 0;
  };
}
const clientIp = request => (request.headers.get('x-real-ip') || request.headers.get('x-forwarded-for') || 'unknown').split(',')[0].trim();
const etagOf = text => `"${createHash('sha256').update(text).digest('hex').slice(0, 32)}"`;

/** Only catalog models; only enabled + prices + version. Never names, response models, tasks or usage. */
export function ownerOverlayOf(snapshot) {
  const overlay = {};
  for (const [key, m] of Object.entries(snapshot.config.models || {})) {
    if (!catalog.has(key)) continue;
    const price = m.price && Number.isSafeInteger(m.price.input) && Number.isSafeInteger(m.price.output) ? { input: m.price.input, output: m.price.output } : null;
    overlay[key] = { enabled: m.enabled === true, price_cny_micro: price, config_version: snapshot.version };
  }
  return overlay;
}

export function createRegistryHandler({ peekConfig = defaultPeek, refreshInBackground = defaultRefresh, now = Date.now } = {}) {
  const limit = tokenBucket(now);
  let lastConfirmed = null;   // { overlay, version } from the most recent non-builtin snapshot seen by this instance
  const respond = (text, { etag, state, request }) => {
    const headers = { ...CORS, 'Content-Type': 'application/json; charset=utf-8', ETag: etag, Vary: 'Accept-Encoding',
      'Cache-Control': state === 'fresh' || state === null ? 'public, max-age=300, stale-while-revalidate=3600' : 'public, max-age=60' };
    if (state) headers['X-Registry-Owner-Overlay'] = state;
    if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers });
    return new Response(text, { status: 200, headers });
  };
  async function GET(request, { document } = {}) {
    const retry = limit(clientIp(request));
    if (retry) return new Response(JSON.stringify({ error: 'rate_limited' }), { status: 429, headers: { ...CORS, 'Content-Type': 'application/json', 'Retry-After': String(retry), 'Cache-Control': 'no-store' } });
    if (document === 'providers') return respond(providersText, { etag: etagOf(providersText), state: null, request });
    if (document !== 'models') return new Response(JSON.stringify({ error: 'not_found' }), { status: 404, headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    // Owner overlay: fixed precedence (design §6). (1) non-builtin cache → overlay, remember it; fresh/stale by age.
    // (2) empty or builtin → last confirmed (stale) if any, else unavailable. Never a blocking read.
    const snap = peekConfig();
    let state, overlay = null;
    if (snap && !snap.builtin) {
      overlay = ownerOverlayOf(snap); lastConfirmed = { overlay, version: snap.version };
      state = now() - snap.at <= FRESH_MS ? 'fresh' : 'stale';
      if (state === 'stale') refreshInBackground(now());
    } else {
      refreshInBackground(now());
      if (lastConfirmed) { overlay = lastConfirmed.overlay; state = 'stale'; } else state = 'unavailable';
    }
    const body = overlay ? { ...modelsDoc, owner_overlay: overlay } : modelsDoc;
    const text = JSON.stringify(body);
    return respond(text, { etag: etagOf(`${state}\n${text}`), state, request });
  }
  async function OPTIONS() { return new Response(null, { status: 204, headers: CORS }); }
  return { GET, OPTIONS };
}

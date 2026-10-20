// Shared request/response helpers for the invite routes: private no-store JSON, same-origin guard and a
// bounded JSON body reader. Errors carry a stable code and an HTTP status, never provider text.
export const reply = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' } });
export const fail = (code, status) => Object.assign(new Error(code), { code, status });

export function assertSameOrigin(request) {
  const origin = request.headers.get('origin');
  if (request.headers.get('sec-fetch-site') === 'cross-site' || (origin && origin !== new URL(request.url).origin)) throw fail('ORIGIN_REJECTED', 403);
}

export async function readJson(request, limit = 8192) {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') throw fail('JSON_REQUIRED', 415);
  const text = await request.text();
  if (Buffer.byteLength(text, 'utf8') > limit) throw fail('INPUT_LIMIT', 413);
  try { return JSON.parse(text); } catch { throw fail('INVALID_INPUT', 422); }
}

export const failure = e => (e?.status ? reply({ ok: false, code: e.code }, e.status) : reply({ ok: false, code: 'INVITE_UNAVAILABLE' }, 503));

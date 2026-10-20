import { resolveAuthorizedUser } from '../lib/auth/resolve-user.js';
import { featureEnabled, featureGranted } from '../lib/auth/feature-flag.js';
import { getServiceSupabase } from '../lib/knowledge/supabase.js';
import { UUID, MAX_BODY, bytes, boundedJSON, digestRPC, generateDigest, fail, digestContract, digestProvenance } from '../lib/knowledge/digest-artifacts.js';
import { resolveTask } from '../lib/llm/client.js';
export const maxDuration = 60;
const reply = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization' } });
export async function POST(request) {
  try {
    const { userId } = await resolveAuthorizedUser(request);
    if (!userId || !UUID.test(userId)) throw fail('DIGEST_UNAUTHORIZED', 401);
    // Second-user design §3.2: reading digests needs the `digest` grant; generating also needs KNOWLEDGE_DIGEST_V2.
    if (!(await featureGranted('digest', userId))) throw fail('DIGEST_FORBIDDEN', 403);
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') throw fail('DIGEST_JSON_REQUIRED', 415);
    const origin = request.headers.get('origin');
    if (request.headers.get('sec-fetch-site') === 'cross-site' || (origin && origin !== new URL(request.url).origin)) throw fail('DIGEST_ORIGIN_REJECTED', 403);
    const input = await boundedJSON(request.body, 4096, AbortSignal.any([request.signal, AbortSignal.timeout(5000)]));
    if (!input || typeof input !== 'object' || !UUID.test(input.id || '') || Object.keys(input).some(k => !['id', 'force', 'action', 'source_revision'].includes(k)) || (input.force !== undefined && typeof input.force !== 'boolean')) throw fail('DIGEST_INVALID_REQUEST', 400);
    if (input.force === true) throw fail('DIGEST_FORCE_UNSUPPORTED', 409);
    const action = input.action === undefined ? 'generate' : input.action;
    if (!['load', 'generate'].includes(action)) throw fail('DIGEST_INVALID_REQUEST', 400);
    // Cache-only reads remain available when manual paid work is disabled.
    const generationEnabled = await featureEnabled('KNOWLEDGE_DIGEST_V2', userId);
    if (action === 'generate' && !generationEnabled) throw fail('DIGEST_DISABLED', 503);
    const sb = getServiceSupabase();
    // One snapshot spans load, claim, generation and publication (design §8). Provenance comes from
    // the configured primary model, so cache-only reads work without a provider key.
    const snapshot = await resolveTask('digest').catch(() => null);
    if (!snapshot) throw fail('DIGEST_UNAVAILABLE');
    const provenance = digestProvenance(digestContract(snapshot.primary));
    const source = await digestRPC(sb, userId, input.id, 'load', provenance);
    if (source.artifact || action === 'load') return reply({ ok: true, cached: !!source.artifact, state: source.artifact ? 'current' : 'unavailable', artifact: source.artifact, source_revision: source.pins, coverage: 'canonical_body', generation_enabled: generationEnabled });
    if (typeof source.body !== 'string' || !source.body.trim()) throw fail('DIGEST_NO_BODY', 422);
    if (bytes(source.body) > MAX_BODY) throw fail('DIGEST_SOURCE_TOO_LARGE', 413);
    if (input.source_revision !== undefined && (!input.source_revision || typeof input.source_revision !== 'object' || Array.isArray(input.source_revision) || Object.keys(input.source_revision).length !== 4 || ['item_id', 'revision_id', 'body_hash', 'capture_epoch'].some(k => input.source_revision[k] !== source.pins[k]))) throw fail('DIGEST_SOURCE_CONFLICT', 409);
    if (snapshot.attempts[0]?.model_id !== snapshot.primary.model_id) throw fail('DIGEST_PROVIDER_UNAVAILABLE');
    if (request.signal.aborted) throw fail('DIGEST_CANCELLED', 504);
    const claim = await digestRPC(sb, userId, input.id, 'claim', provenance, source.pins);
    if (claim.artifact) return reply({ ok: true, cached: true, state: 'current', artifact: claim.artifact, source_revision: claim.pins, coverage: 'canonical_body' });
    if (request.signal.aborted) throw fail('DIGEST_CANCELLED', 504);
    const digest = await generateDigest(source.body, request.signal, snapshot, userId);
    const result = await digestRPC(sb, userId, input.id, 'publish', provenance, source.pins, claim.token, digest);
    return reply({ ok: true, cached: false, state: 'current', artifact: result.artifact, source_revision: result.pins, coverage: 'canonical_body' });
  } catch (error) {
    return reply({ ok: false, error: error.status ? error.message : 'DIGEST_UNAVAILABLE', state: 'unavailable', cached: false }, error.status || 503);
  }
}

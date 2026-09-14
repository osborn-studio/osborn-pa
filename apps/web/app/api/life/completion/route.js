import { resolveAuthorizedUser } from '../../lib/auth/resolve-user.js';
import { readBoundedJson } from '../../lib/knowledge/reader-api.js';
import { completeLifeCommand, LifeCompletionError } from '../../lib/services/life-completion-command.js';
import { completionUserId, lifeCompletionCommandsEnabled } from '../../lib/services/life-completion-rollout.js';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const response = (body, status = 200) => Response.json(body, {
  status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
});
const failure = (code, message, status) => response({ error: { code, message } }, status);

export async function POST(request) {
  try {
    const identity = await resolveAuthorizedUser(request);
    if (!completionUserId(identity?.userId)) return failure('UNAUTHORIZED', 'Unauthorized.', 401);
    if (!lifeCompletionCommandsEnabled(identity.userId)) return failure('NOT_FOUND', 'Not found.', 404);
    let body;
    try {
      // Match the media type exactly; the shared reader enforces streamed bytes.
      if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        throw new Error('INVALID_COMMAND');
      }
      body = await readBoundedJson(request, 16 * 1024);
    } catch (error) {
      return error?.status === 413
        ? failure('BODY_TOO_LARGE', 'Request body is too large.', 413)
        : failure('INVALID_COMMAND', 'Invalid completion command.', 400);
    }
    return response(await completeLifeCommand(body, identity.userId));
  } catch (error) {
    if (error instanceof LifeCompletionError) return failure(error.code, error.message, error.status);
    return failure('INTERNAL_ERROR', 'Completion command failed.', 500);
  }
}

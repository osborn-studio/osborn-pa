import { resolveAuthorizedUser } from '../../../lib/auth/resolve-user.js';
import { readBoundedJson } from '../../../lib/knowledge/reader-api.js';
import { completeLifeCommandV2, LifeCompletionV2Error } from '../../../lib/services/life-completion-command-v2.js';
import { completionUserId, lifeCompletionCommandsEnabled } from '../../../lib/services/life-completion-rollout.js';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const response = (body, status = 200) => Response.json(body, {
  status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
});
const failure = (code, message, status) => response({ error: { code, message } }, status);

// No GET or other method handlers: unsupported methods use framework 405.
export async function POST(request) {
  try {
    const identity = await resolveAuthorizedUser(request);
    const userId = completionUserId(identity?.userId);
    if (!userId) return failure('UNAUTHORIZED', 'Unauthorized.', 401);
    if (!lifeCompletionCommandsEnabled(userId)) return failure('NOT_FOUND', 'Not found.', 404);
    let body;
    try {
      if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        throw new Error('INVALID_COMMAND');
      }
      body = await readBoundedJson(request, 16 * 1024);
    } catch (error) {
      return error?.status === 413
        ? failure('BODY_TOO_LARGE', 'Request body is too large.', 413)
        : failure('INVALID_COMMAND', 'Invalid completion command.', 400);
    }
    return response(await completeLifeCommandV2(body, userId));
  } catch (error) {
    if (error instanceof LifeCompletionV2Error) return failure(error.code, error.message, error.status);
    return failure('INTERNAL_ERROR', 'Completion command failed.', 500);
  }
}

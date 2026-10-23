// GET /api/agent/v1/openapi.json — the OpenAPI 3.1 description of the REST face, generated from the tool registry (spec §4.4).
// Public by design (schema only: no examples, no user data), cacheable for five minutes. No credential is read.
import { allowedOrigins } from '../../../lib/agent-gateway/transport.js';
import { buildOpenApi } from '../../../lib/agent-gateway/openapi.js';

export const dynamic = 'force-dynamic';

export function GET() {
  return new Response(JSON.stringify(buildOpenApi(allowedOrigins()[0])), {
    status: 200,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff' },
  });
}

// POST /api/agent/v1/<tool-name> — the REST face of the agent gateway (spec §4.4; package G-c): the body is the tool input, the
// response is the tool output. `[tool]` is one segment holding the whole dotted name (pa.goals.list). Behaviour lives in
// lib/agent-gateway/rest.js. Bearer `agent` api_token only; stateless; no CORS headers.
import { handleRest } from '../../../lib/agent-gateway/rest.js';

export const dynamic = 'force-dynamic';

export async function POST(request, { params }) {
  const { tool } = await params;
  return handleRest(request, tool);
}

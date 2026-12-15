// /api/mcp — MCP Streamable HTTP endpoint (agent gateway spec §2, §3.4, §4.1; package G-c). All behaviour lives in
// lib/agent-gateway/mcp.js so it is testable without Next; this file only binds HTTP methods.
// Bearer `agent` api_token only (never a session cookie, never a token in the URL); stateless; no CORS headers.
import { handleMcp } from '../lib/agent-gateway/mcp.js';
import { getMcpSupabase as getDb } from '../lib/knowledge/supabase.js';

export const dynamic = 'force-dynamic';

export const POST = request => handleMcp(request, { principal: { getDb }, invoke: { metered: true, getDb } });
// 405 (Allow: POST): no server-to-client stream (GET) and no session to end (DELETE).
export const GET = request => handleMcp(request);
export const DELETE = request => handleMcp(request);

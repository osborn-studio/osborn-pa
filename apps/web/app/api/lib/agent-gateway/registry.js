// app/api/lib/agent-gateway/registry.js
// The phase-1 tool catalogue as data (agent gateway spec §3.2, §4). One definition per tool drives every surface: the MCP
// tools/list entry, the REST route and the OpenAPI document (G-c) read this registry; invokeTool runs it.
//   { name, description, scope|null, feature|null, rateClasses[], write, annotations, inputSchema, outputSchema,
//     hints?, hashInput?, check?(args, {now}), handler(args, ctx), project(raw, ctx) }
import { assertSchema } from './validate.js';
import { whoami } from './tools/whoami.js';
import { goalsList, goalsCreate, goalsUpdate, goalsComplete } from './tools/goals.js';
import { scheduleList, schedulePlace, scheduleMove } from './tools/schedule.js';
import { prioritiesToday } from './tools/priorities.js';
import { knowledgeSearch, knowledgeSave } from './tools/knowledge.js';

export const TOOLS = Object.freeze([
  whoami, goalsList, goalsCreate, goalsUpdate, goalsComplete, scheduleList, schedulePlace, scheduleMove, prioritiesToday, knowledgeSearch, knowledgeSave,
].map(tool => Object.freeze(tool)));

// A malformed schema fails at import, and a write tool without an idempotency key cannot be registered (G6).
const byName = new Map();
for (const tool of TOOLS) {
  assertSchema(tool.inputSchema);
  if (byName.has(tool.name)) throw new Error(`duplicate tool ${tool.name}`);
  if (tool.write && !tool.inputSchema.required?.includes('idempotency_key')) throw new Error(`${tool.name}: write tools require idempotency_key`);
  if (Object.hasOwn(tool.inputSchema.properties || {}, 'user_id') || tool.inputSchema.additionalProperties !== false) throw new Error(`${tool.name}: no user_id, closed schemas only`);
  byName.set(tool.name, tool);
}

export const getTool = name => (typeof name === 'string' ? byName.get(name) ?? null : null);

/** The public descriptor of a tool: what tools/list and OpenAPI show. No handler, no internals. */
function describeTool(tool) {
  return { name: tool.name, description: tool.description, scope: tool.scope, inputSchema: tool.inputSchema, outputSchema: tool.outputSchema, annotations: tool.annotations };
}

/**
 * tools/list for a token (G2): filtered by the token's scopes only. Features are the owner's decision and are not consulted
 * here; a missing grant surfaces as FEATURE_NOT_GRANTED on the call. Tools without a scope (pa.whoami) are always listed.
 */
export function listToolsFor(scopes) {
  const held = new Set(Array.isArray(scopes) ? scopes : []);
  return TOOLS.filter(tool => tool.scope === null || held.has(tool.scope)).map(describeTool);
}

export const listAllTools = () => TOOLS.map(describeTool);

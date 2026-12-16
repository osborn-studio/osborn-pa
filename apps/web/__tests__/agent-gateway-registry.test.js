// Registry, scope filtering (G2) and the source-level guards (G4, G11, G1) for lib/agent-gateway.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TOOLS, getTool, listAllTools, listToolsFor } from '../app/api/lib/agent-gateway/registry.js';
import { ERROR_STATUS } from '../app/api/lib/agent-gateway/errors.js';

const names = list => list.map(t => t.name);

describe('listToolsFor (tools/list)', () => {
  it('an empty scope list sees only pa.whoami', () => expect(names(listToolsFor([]))).toEqual(['pa.whoami']));
  it('life:read lists the three read tools of the calendar, nothing that writes', () => {
    expect(names(listToolsFor(['life:read'])).sort()).toEqual(['pa.goals.list', 'pa.priorities.today', 'pa.schedule.list', 'pa.whoami']);
  });
  it('life:write lists the five Life OS writers', () => {
    expect(names(listToolsFor(['life:write'])).sort()).toEqual(['pa.goals.complete', 'pa.goals.create', 'pa.goals.update', 'pa.schedule.move', 'pa.schedule.place', 'pa.whoami']);
  });
  it('knowledge scopes list search / save separately', () => {
    expect(names(listToolsFor(['knowledge:read'])).sort()).toEqual(['pa.knowledge.search', 'pa.whoami']);
    expect(names(listToolsFor(['knowledge:capture'])).sort()).toEqual(['pa.knowledge.save', 'pa.whoami']);
  });
  it('all scopes list all eleven', () => expect(listToolsFor(['knowledge:read', 'knowledge:capture', 'life:read', 'life:write'])).toHaveLength(11));
  it('filters by scope only: features are not consulted (no db, no grants involved)', () => {
    expect(names(listToolsFor(['life:write'])).length).toBe(6);
  });
  it('tolerates garbage and ignores unknown scopes', () => {
    expect(names(listToolsFor(undefined))).toEqual(['pa.whoami']);
    expect(names(listToolsFor(['nope', 'life:admin']))).toEqual(['pa.whoami']);
  });
  it('descriptors expose the contract and no internals', () => {
    for (const d of listAllTools()) {
      expect(Object.keys(d).sort()).toEqual(['annotations', 'description', 'inputSchema', 'name', 'outputSchema', 'scope']);
      expect(d).not.toHaveProperty('handler');
    }
  });
  it('read tools are annotated read-only, write tools are not', () => {
    for (const tool of TOOLS) expect(tool.annotations.readOnlyHint).toBe(!tool.write);
  });
  it('maps every code to the documented HTTP status', () => {
    expect(ERROR_STATUS).toMatchObject({ UNAUTHORIZED: 401, SCOPE_REQUIRED: 403, FEATURE_NOT_GRANTED: 403, INVALID_INPUT: 400, NOT_FOUND: 404, IDEMPOTENCY_MISMATCH: 409,
      IDEMPOTENCY_PENDING: 409, RATE_LIMITED: 429, TEMPORARILY_UNAVAILABLE: 503, STALE_UPDATE: 409 });
  });
  it('requires the features the spec names', () => {
    expect(Object.fromEntries(TOOLS.map(t => [t.name, t.feature]))).toEqual({
      'pa.whoami': null, 'pa.goals.list': 'life_completion', 'pa.goals.create': 'life_completion', 'pa.goals.update': 'life_completion', 'pa.goals.complete': 'life_completion',
      'pa.schedule.list': 'life_completion', 'pa.schedule.place': 'life_completion', 'pa.schedule.move': 'life_completion', 'pa.priorities.today': 'life_completion',
      'pa.knowledge.search': 'knowledge_reader', 'pa.knowledge.save': 'knowledge_capture',
    });
    expect(getTool('pa.knowledge.save').scope).toBe('knowledge:capture');
  });
});

/** Every source file under lib/agent-gateway. */
const root = new URL('../app/api/lib/agent-gateway/', import.meta.url).pathname;
const walk = dir => readdirSync(dir).flatMap(entry => (statSync(join(dir, entry)).isDirectory() ? walk(join(dir, entry)) : [join(dir, entry)]));
const sources = walk(root).filter(file => file.endsWith('.js')).map(file => [file.slice(root.length), readFileSync(file, 'utf8').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')]);

describe('source guards over lib/agent-gateway', () => {
  it('finds the modules it is meant to guard', () => {
    expect(sources.map(([f]) => f)).toEqual(expect.arrayContaining(['invoke.js', 'registry.js', 'principal.js', 'project.js', 'rate-limit.js', 'tools/goals.js', 'tools/knowledge.js']));
  });
  it('G4: no table queries (.from(...)) in the gateway: reads go through service functions, writes through RPCs', () => {
    for (const [file, text] of sources) expect(text, file).not.toMatch(/\.from\s*\(|\bfrom\s*\(\s*['"`]/);
  });
  it('G4: the only direct database verb is rpc(), against the gateway RPC allow-list', () => {
    const allowed = new Set(['agent_metered_call', 'agent_rate_take', 'agent_call_observe', 'agent_goal_create', 'agent_goal_update', 'agent_goal_complete', 'agent_goal_place', 'agent_event_move', 'agent_capture']);
    const used = new Set();
    for (const [, text] of sources) for (const m of text.matchAll(/\.rpc\s*\(\s*(?:'([a-z_]+)'|([^'\s,)]+))/g)) used.add(m[1] ?? `dynamic:${m[2]}`);
    for (const m of sources.flatMap(([, text]) => [...text.matchAll(/callWriteRpc\(\s*ctx\s*,\s*'([a-z_]+)'/g)])) used.add(m[1]);
    expect([...used].filter(name => !allowed.has(name) && name !== 'dynamic:rpc' && name !== 'dynamic:name')).toEqual([]);
    expect([...used].filter(name => allowed.has(name)).length).toBeGreaterThanOrEqual(8);
  });
  it('G4: reads never call the persisting listGoals', () => {
    for (const [file, text] of sources) expect(text, file).not.toMatch(/\blistGoals\b(?!ReadOnly)/);
  });
  it('G11: no embedding, vector / hybrid search, title generation, classification, provider or network call', () => {
    const banned = /searchGrainsVector|searchGrainsHybrid|embedText|generateTitle|classifyContent|autoAnalyzeSaved|\bfetch\s*\(|llm\/|llm\.js|openai|anthropic/i;
    for (const [file, text] of sources) expect(text, file).not.toMatch(banned);
  });
  it('G1: the gateway never reads cookies or sessions', () => {
    for (const [file, text] of sources) expect(text, file).not.toMatch(/cookies\s*\(|get\(\s*['"]cookie['"]|getServerSupabase|resolveAuthorizedUser|resolveUser\b/i);
  });
  it('G3: no tool takes or reads a user id from arguments', () => {
    for (const [file, text] of sources.filter(([f]) => f.startsWith('tools/'))) expect(text, file).not.toMatch(/args\.user_?id|args\.userId|args\[['"]user/);
  });
});

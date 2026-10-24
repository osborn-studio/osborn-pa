// A gateway wired to fakes: an injectable db, feature grants, service stubs and an audit scheduler that runs inline.
import { vi } from 'vitest';
import { invokeTool } from '../../app/api/lib/agent-gateway/invoke.js';
import { A, EVENT_ID, GOAL_ID, NOW, captureReply, eventWire, goalWire, hitRow, makeDb } from './agent-gateway-fixtures.js';

export const ALL_FEATURES = ['life_completion', 'knowledge_reader', 'knowledge_capture'];

export function defaultReplies() {
  return {
    agent_goal_create: p => ({ ok: true, goal: goalWire({ text: p.p_text, column: p.p_horizon }) }),
    agent_goal_update: p => ({ ok: true, goal: goalWire({ ...(p.p_patch.text ? { text: p.p_patch.text } : {}) }) }),
    agent_goal_complete: p => ({ ok: true, goal: goalWire({ done: p.p_done, status: p.p_done ? 'done' : 'todo' }), synced_events: 1 }),
    agent_goal_place: () => ({ ok: true, goal_id: GOAL_ID, event: eventWire(), link_id: '12121212-1212-4212-8212-121212121212', sync_completion: true }),
    agent_event_move: () => ({ ok: true, event: eventWire({ date: '2026-10-25' }) }),
    agent_capture: () => captureReply(),
  };
}

/** @param {{ replies?: object, features?: string[], services?: object, domain?: object }} [options] */
export function makeGateway({ replies = {}, features = ALL_FEATURES, services = {}, domain } = {}) {
  const db = makeDb({ ...defaultReplies(), ...replies });
  const pending = [];
  const granted = new Set(features);
  const stubs = {
    listGoalsReadOnly: vi.fn(async () => [goalWire()]),
    listScheduleItems: vi.fn(async () => [eventWire()]),
    listGoalIdsForEvents: vi.fn(async () => new Map([[EVENT_ID, GOAL_ID]])),
    searchGrains: vi.fn(async (q) => ({ query: q, hits: [hitRow()] })),
    getApiTokenLabel: vi.fn(async () => 'Claude Code'),
    buildLegacyCaptureInput: vi.fn(async (payload) => ({ capture: { type: payload.type, content: payload.content, channel: 'agent', client_event_uuid: A }, options: { strategy: 'auto', title: payload.extracted?.title ?? null, external: null } })),
    ...services,
  };
  const deps = {
    getDb: () => db,
    userHasFeature: vi.fn(async (_user, feature) => granted.has(feature)),
    now: () => NOW,
    nowMs: (() => { let t = 1000; return () => (t += 5); })(),
    schedule: fn => { pending.push(fn()); },
    services: stubs,
    ...(domain ? { domain } : {}),
  };
  return {
    db, deps, services: stubs, granted,
    call: (principal, name, args) => invokeTool(principal, name, args, deps),
    flush: async () => { await Promise.all(pending.splice(0)); },
  };
}

// Deploy preconditions for per-user spend admission (second-user design §3.5), pure decision logic.
// The runtime fails closed per call when these are not met (SPEND_BOUND_UNAVAILABLE without model
// prices, SPEND_LIMIT_MISSING without limit rows), so an operator checks them before applying
// migration 20261011110000 and deploying: apps/web/scripts/check-spend-preconditions.mjs.
// Inputs are plain data (the current LLM config, the granted users and their limit rows); the
// output names only model ids, task names and user counts — never prices, config bodies or ids.
export const PRICES_REQUIRED = 'LLM_MODEL_PRICES_REQUIRED: every enabled model used by a task needs price.input and price.output before P0-d';
export const LIMIT_ROWS_REQUIRED = 'SPEND_LIMIT_ROWS_REQUIRED: every user with a feature_grant needs llm_text and embedding limits before P0-d';
export const REQUIRED_METERS = Object.freeze(['llm_text', 'embedding']);

const priced = v => typeof v === 'number' && Number.isFinite(v) && v >= 0;

/** Enabled models referenced by any task whose price is incomplete: [{ model_id, tasks }]. */
export function unpricedTaskModels(config) {
  const models = config?.models && typeof config.models === 'object' ? config.models : {};
  const tasks = config?.tasks && typeof config.tasks === 'object' ? config.tasks : {};
  const byModel = new Map();
  for (const [task, tc] of Object.entries(tasks)) {
    for (const id of Array.isArray(tc?.models) ? tc.models : []) {
      const m = models[id];
      if (!m || m.enabled !== true) continue;
      if (priced(m.price?.input) && priced(m.price?.output)) continue;
      if (!byModel.has(id)) byModel.set(id, []);
      byModel.get(id).push(task);
    }
  }
  return [...byModel].map(([model_id, taskList]) => ({ model_id, tasks: taskList.sort() })).sort((a, b) => a.model_id.localeCompare(b.model_id));
}

/**
 * Granted users missing a required meter. `grants`: [{ user_id }] (any feature); `limits`:
 * [{ user_id, meter }]. Returns the count and the per-meter counts, never the user ids.
 */
export function usersMissingLimits(grants, limits) {
  const have = new Map();
  for (const l of Array.isArray(limits) ? limits : []) {
    if (!have.has(l.user_id)) have.set(l.user_id, new Set());
    have.get(l.user_id).add(l.meter);
  }
  const users = new Set((Array.isArray(grants) ? grants : []).map(g => g.user_id).filter(Boolean));
  const missingBy = Object.fromEntries(REQUIRED_METERS.map(m => [m, 0]));
  let missing = 0;
  for (const u of users) {
    const meters = have.get(u) ?? new Set();
    const gaps = REQUIRED_METERS.filter(m => !meters.has(m));
    if (gaps.length === 0) continue;
    missing++;
    for (const m of gaps) missingBy[m]++;
  }
  return { granted_users: users.size, missing_users: missing, missing_by_meter: missingBy };
}

/** Full decision: { ok, problems: [{ code, message, detail }] } with only non-sensitive detail. */
export function evaluateSpendPreconditions({ config, grants, limits }) {
  const problems = [];
  const unpriced = unpricedTaskModels(config);
  if (unpriced.length) problems.push({ code: 'LLM_MODEL_PRICES_REQUIRED', message: PRICES_REQUIRED, detail: { models: unpriced } });
  const users = usersMissingLimits(grants, limits);
  if (users.missing_users > 0) problems.push({ code: 'SPEND_LIMIT_ROWS_REQUIRED', message: LIMIT_ROWS_REQUIRED, detail: users });
  return { ok: problems.length === 0, problems, summary: { task_models_checked: countTaskModels(config), granted_users: users.granted_users } };
}

function countTaskModels(config) {
  const tasks = config?.tasks && typeof config.tasks === 'object' ? config.tasks : {};
  return new Set(Object.values(tasks).flatMap(tc => (Array.isArray(tc?.models) ? tc.models : []))).size;
}

// The analysis model the cloud Brain worker runs (knowledge loop item 10). Brain reports its
// configured model on every claim; PA uses the latest report for new jobs. The model is switched
// only on the Brain host (budget migration). Without a report, the original default applies.
export const BRAIN_MODELS = ['deepseek-flash', 'deepseek-v4-pro'];
export const DEFAULT_BRAIN_MODEL = 'deepseek-flash';

/** Never throws: an unavailable report means the default model. With an authorization ID that
 * already exists, its stored model is returned so a retried enqueue replays identically. */
export async function currentBrainModel(db, userId, authorizationId) {
  try {
    const { data, error } = await db.rpc('brain_machine_model', { p_user: userId, p_action: 'get', p_input: authorizationId ? { authorization_id: authorizationId } : {} });
    return !error && data?.ok === true && BRAIN_MODELS.includes(data.model) ? data.model : DEFAULT_BRAIN_MODEL;
  } catch {
    return DEFAULT_BRAIN_MODEL;
  }
}

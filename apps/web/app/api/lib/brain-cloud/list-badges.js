import { machineBadge } from './verdict.js';
import { featureEnabled } from '../auth/feature-flag.js';

// Reader list badges: the overall score and reading verdict of each listed article's latest
// live analysis. Best effort — a failed status read leaves the list exactly as it was.
export async function attachMachineBadges(articles, { db, getDb, userId, env = process.env, timeoutMs = 3000 }) {
  if (!articles?.length || !(await featureEnabled('BRAIN_MACHINE_ENABLED', userId, env))) return articles;
  let timer;
  try {
    const request = (db ?? getDb()).rpc('brain_machine_article_status', {
      p_user: userId, p_saved_ids: articles.map((a) => a.id),
    });
    const bounded = typeof request?.abortSignal === 'function' ? request.abortSignal(AbortSignal.timeout(timeoutMs)) : request;
    // The badge is optional: a stalled read must never hold back articles already fetched.
    const deadline = new Promise((resolve) => { timer = setTimeout(() => resolve({ timedOut: true }), timeoutMs); });
    const { data, error, timedOut } = await Promise.race([bounded, deadline]);
    if (timedOut || error || !Array.isArray(data)) return articles;
    const byId = new Map(data.map((row) => [row.saved_id, machineBadge(row)]));
    return articles.map((a) => {
      const badge = byId.get(a.id);
      return badge ? { ...a, machine: badge } : a;
    });
  } catch {
    return articles;
  } finally {
    clearTimeout(timer);
  }
}

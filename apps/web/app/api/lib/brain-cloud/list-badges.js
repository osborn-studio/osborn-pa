import { machineBadge } from './verdict.js';

// Reader list badges: the overall score and reading verdict of each listed article's latest
// live analysis. Best effort — a failed status read leaves the list exactly as it was.
export async function attachMachineBadges(articles, { db, getDb, userId, env = process.env }) {
  if (env.BRAIN_MACHINE_ENABLED !== 'owner' || !userId || !articles?.length) return articles;
  try {
    const { data, error } = await (db ?? getDb()).rpc('brain_machine_article_status', {
      p_user: userId, p_saved_ids: articles.map((a) => a.id),
    });
    if (error || !Array.isArray(data)) return articles;
    const byId = new Map(data.map((row) => [row.saved_id, machineBadge(row)]));
    return articles.map((a) => {
      const badge = byId.get(a.id);
      return badge ? { ...a, machine: badge } : a;
    });
  } catch {
    return articles;
  }
}

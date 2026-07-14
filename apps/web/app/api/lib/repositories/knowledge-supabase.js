import { assertRepositoryContract } from "@osborn-pa/domain";
import {
  checkDuplicate,
  enqueue,
  findByExternalIdentity,
  getSupabase,
  recordSavedUrl,
} from "../knowledge/supabase.js";

export function createKnowledgeRepository({ supabase = null } = {}) {
  const repo = {
    getByUrl: async (url) => {
      const result = await checkDuplicate(url);
      return result.isDuplicate ? result.existingRecord : null;
    },
    getByExternalIdentity: async ({ userId, channel, externalId }) => {
      return findByExternalIdentity({ userId, channel, externalId });
    },
    create: async (input) => {
      return (await recordSavedUrl(input)) || { ok: true };
    },
    update: async (url, patch) => {
      const sb = supabase || getSupabase();
      const { error } = await sb.from("saved_urls").update(patch).eq("url", url);
      if (error) throw error;
      return { ok: true };
    },
    updateLifecycle: async (id, patch, scope = {}) => {
      const sb = supabase || getSupabase();
      let query = sb.from("saved_urls").update(patch).eq("id", id);
      if (scope.userId) query = query.eq("user_id", scope.userId);
      const { error } = await query;
      if (error) throw error;
      return { ok: true };
    },
    enqueue: async (article) => enqueue(article),
  };

  return assertRepositoryContract("knowledge", repo);
}

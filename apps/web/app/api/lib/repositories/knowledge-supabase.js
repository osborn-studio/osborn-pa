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
    getByUrl: async (url, scope = {}) => {
      const result = await checkDuplicate(url, supabase, scope);
      return result.isDuplicate ? result.existingRecord : null;
    },
    getByExternalIdentity: async ({ userId, channel, externalId }) => {
      return findByExternalIdentity({ userId, channel, externalId }, supabase);
    },
    create: async (input) => {
      const record = await recordSavedUrl(input, supabase);
      if (!record?.id) {
        throw new Error("saved_urls insert returned no canonical record");
      }
      return record;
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
    enqueue: async (article) => enqueue(article, supabase),
  };

  return assertRepositoryContract("knowledge", repo);
}

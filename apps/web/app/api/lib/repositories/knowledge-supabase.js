import { assertRepositoryContract } from "@osborn-pa/domain";
import {
  checkDuplicate,
  enqueue,
  getSupabase,
  recordSavedUrl,
} from "../knowledge/supabase.js";

export function createKnowledgeRepository() {
  const repo = {
    getByUrl: async (url) => {
      const result = await checkDuplicate(url);
      return result.isDuplicate ? result.existingRecord : null;
    },
    create: async (input) => {
      await recordSavedUrl(input);
      return { ok: true };
    },
    update: async (url, patch) => {
      const sb = getSupabase();
      const { error } = await sb.from("saved_urls").update(patch).eq("url", url);
      if (error) throw error;
      return { ok: true };
    },
    enqueue: async (article) => enqueue(article),
  };

  return assertRepositoryContract("knowledge", repo);
}

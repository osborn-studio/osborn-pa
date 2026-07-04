import { assertRepositoryContract } from "@osborn-pa/domain";
import {
  applyReadScope,
  checkDuplicate,
  enqueue,
  getSupabase,
  recordSavedUrl,
} from "../knowledge/supabase.js";

// Phase 3 scoping：scope 在构造时绑定（每请求构造一次），
// 契约方法签名保持不变（assertRepositoryContract 校验）。
export function createKnowledgeRepository(scope = {}) {
  const repo = {
    getByUrl: async (url) => {
      const result = await checkDuplicate(url, scope);
      return result.isDuplicate ? result.existingRecord : null;
    },
    create: async (input) => {
      return (await recordSavedUrl(input, scope)) || { ok: true };
    },
    update: async (url, patch) => {
      const sb = getSupabase();
      const { error } = await applyReadScope(
        sb.from("saved_urls").update(patch).eq("url", url),
        scope,
      );
      if (error) throw error;
      return { ok: true };
    },
    enqueue: async (article) => enqueue(article, scope),
  };

  return assertRepositoryContract("knowledge", repo);
}

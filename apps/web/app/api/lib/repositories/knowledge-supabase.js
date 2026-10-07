import { assertRepositoryContract } from "@osborn-pa/domain";
import {
  applyReadScope,
  checkDuplicate,
  enqueue,
  findByExternalIdentity,
  getSupabase,
  recordSavedUrl,
} from "../knowledge/supabase.js";

// Phase 3 scoping：scope 在构造时绑定（每请求构造一次），契约方法签名保持
// 不变（assertRepositoryContract 校验）。`supabase` 让 user-scoped 的
// knowledge-to-action 写入注入 service client（绕过 RLS），scope 仍做多租户过滤。
export function createKnowledgeRepository(scope = {}, { supabase = null } = {}) {
  const repo = {
    getByUrl: async (url) => {
      const result = await checkDuplicate(url, scope, supabase);
      return result.isDuplicate ? result.existingRecord : null;
    },
    getByExternalIdentity: async ({ userId, channel, externalId }) => {
      return findByExternalIdentity({ userId, channel, externalId }, supabase);
    },
    create: async (input) => {
      const record = await recordSavedUrl(input, scope, supabase);
      if (!record?.id) {
        throw new Error("saved_urls insert returned no canonical record");
      }
      return record;
    },
    replaceOwned: async (id, input) => {
      if (!scope.userId) throw new Error("user_scope_required");
      const sb = supabase || getSupabase();
      // A row imported into the canonical layer keeps its body: Brain requires the revision body
      // to equal saved_urls.content, so a legacy overwrite would orphan the analysis source.
      const imported = await sb.from("content_item").select("id").eq("user_id", scope.userId).eq("saved_url_id", id)
        .not("current_revision_id", "is", null).limit(1).maybeSingle();
      if (imported.error) throw imported.error;
      if (imported.data) throw Object.assign(new Error("CANONICAL_OVERWRITE_UNSUPPORTED"), { code: "CANONICAL_OVERWRITE_UNSUPPORTED" });
      const { data, error } = await sb.from("saved_urls").update({
        title: input.title, tags: input.tags || [], obsidian_path: input.obsidianPath,
        summary: input.summary || null, content: input.content || null, source_type: input.sourceType || null,
      }).eq("id", id).eq("user_id", scope.userId).select("id, url, title, tags, obsidian_path, created_at, channel, source_type").maybeSingle();
      if (error) throw error;
      if (!data) throw new Error("knowledge_not_found");
      return data;
    },
    update: async (url, patch) => {
      const sb = supabase || getSupabase();
      const { error } = await applyReadScope(
        sb.from("saved_urls").update(patch).eq("url", url),
        scope,
      );
      if (error) throw error;
      return { ok: true };
    },
    ownsSaved: async (id, ownerScope = {}) => {
      const userId = ownerScope.userId || scope.userId || null;
      if (!userId) throw new Error("user_scope_required");
      const sb = supabase || getSupabase();
      const { data, error } = await sb.from("saved_urls").select("id").eq("id", id).eq("user_id", userId).maybeSingle();
      if (error) throw error;
      return !!data;
    },
    updateLifecycle: async (id, patch, lifecycleScope = {}) => {
      // saved_urls sits behind the legacy write fence; the only lifecycle transition is
      // "converted" (optionally corpus ready), applied by a permitted service RPC.
      const userId = lifecycleScope.userId || scope.userId || null;
      if (!userId) throw new Error("user_scope_required");
      const keys = Object.keys(patch || {});
      if (patch?.action_state !== "converted"
        || keys.some((key) => !["action_state", "actionized_at", "corpus_state"].includes(key))
        || (patch.corpus_state !== undefined && patch.corpus_state !== "ready")) {
        throw new Error("unsupported_lifecycle_patch");
      }
      const sb = supabase || getSupabase();
      const { data, error } = await sb.rpc("knowledge_lifecycle_convert", {
        p_user: userId, p_saved: id, p_corpus_ready: patch.corpus_state === "ready",
      });
      if (error) throw error;
      if (data?.code === "NOT_FOUND") throw new Error("knowledge_not_found");
      if (data?.ok !== true) throw new Error("knowledge_lifecycle_failed");
      return data;
    },
    enqueue: async (article) => enqueue(article, scope, supabase),
  };

  return assertRepositoryContract("knowledge", repo);
}

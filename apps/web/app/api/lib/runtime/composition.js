import { legacyKnowledgeConsumerState } from "../../../../lib/local/legacy-knowledge-consumer-policy.js";
import { legacyCanonicalIngestEnabled, saveLegacyCapture } from "../knowledge/legacy-capture-adapter.js";
import { isNonOwnerUser } from "../auth/owner-integration.js";
import { getServiceSupabase } from "../knowledge/supabase.js";
import { channelImportEligible, guardLegacySave, importChannelArticle } from "../knowledge/channel-import.js";
import { createActivityRepository } from "../repositories/activity-supabase.js";
import { persistCanonical } from "../knowledge/canonical-store.js";
import { createKnowledgeRepository } from "../repositories/knowledge-supabase.js";
import { createReviewRepository } from "../repositories/review-supabase.js";
import { createNotionGoalRepository } from "../repositories/notion-goals.js";
import { createNotionScheduleRepository } from "../repositories/notion-schedule.js";
import { pullInboxItems, processInboxGoal } from "../services/inbox.js";
import { saveKnowledge } from "../services/knowledge-save.js";
import { enqueueKnowledgeReview, listDueReviewItems, resolveReviewItem } from "../services/review-queue.js";
import { createGoal, listGoals, updateGoal } from "../services/goals.js";
import { createScheduleItem, listScheduleItems, updateScheduleItem } from "../services/schedule.js";
import {
  createGoal as createCanonicalGoal,
  listGoals as listCanonicalGoals,
  updateGoal as updateCanonicalGoal,
} from "../services/canonical-goals.js";
import {
  createScheduleItem as createCanonicalSchedule,
  listScheduleItems as listCanonicalSchedule,
  updateScheduleItem as updateCanonicalSchedule,
} from "../services/canonical-schedule.js";
import { createTask, listTasks, updateTask } from "../services/canonical-tasks.js";
import { executeLifeCommand } from "../services/life-commands.js";
import { createUnderstandLifeCommandService } from "../services/understand-life-commands.js";
import { listReviews, upsertReview } from "../services/reviews.js";
import { isCanonicalEnabled } from "../../life/_canonical-flag.js";
import { linkGoalToEvent, removeLinkedEventsForGoal, syncGoalCompletionToLinkedEvent } from "../services/life-links.js";
import {
  createUnderstoodGoal,
  createUnderstoodSchedule,
  handleUnderstoodDelete,
  handleUnderstoodCorrection,
  handleUnderstoodUpdate,
  moveUnderstoodGoalToSchedule,
  moveUnderstoodScheduleToGoal,
  queryUnderstoodGoals,
  queryUnderstoodSchedule,
} from "../services/understand-actions.js";

export function createGoalService() {
  const repo = createNotionGoalRepository();

  return {
    list: () => listGoals({ repo }),
    create: (payload) => createGoal(payload, { repo }),
    update: (pageId, payload) => updateGoal(pageId, payload, { repo }),
  };
}

export function createScheduleService() {
  const repo = createNotionScheduleRepository();

  return {
    list: (query) => listScheduleItems(query, { repo }),
    create: (payload) => createScheduleItem(payload, { repo }),
    update: (pageId, payload) => updateScheduleItem(pageId, payload, { repo }),
  };
}

export function createLifeLinkService() {
  const goalRepo = createNotionGoalRepository();
  const scheduleRepo = createNotionScheduleRepository();

  return {
    linkGoalToEvent: (payload) => linkGoalToEvent(payload, { goalRepo, scheduleRepo }),
    removeLinkedEventsForGoal: (payload) => removeLinkedEventsForGoal(payload, { scheduleRepo }),
    syncGoalCompletionToLinkedEvent: (payload) => syncGoalCompletionToLinkedEvent(payload, { scheduleRepo }),
  };
}

const refusal = (code) => ({ error: code, code, statusCode: 409 });

export function createKnowledgeService(scope = {}) {
  return {
    save: async (payload, context = {}) => {
      // Production enables owner-only RLS on saved_urls and articles_queue,
      // so a user-scoped save must go through the service client; the
      // repository still stamps user_id and applies scope on every write.
      const userId = context.userId || scope.userId || null;
      // Second-user design §3.3 (P0-c): a resolved user who is not the owner always takes the
      // canonical ingest (knowledge_capture_legacy → knowledge_capture). The legacy path below —
      // direct vault write, legacy `pending` articles_queue row, synchronous classification — is
      // the owner's alone; a non-owner never reaches it, whatever the legacy-ingest flag or the
      // legacy consumer state says. The canonical RPC's own `waiting_for_body` queue row is the
      // per-user materialization contract (the same one the owner's capture-v2 captures get); it
      // is consumed by that user's materializer transport, never by the owner's knowledge-sync,
      // which dequeues only `status = 'pending' AND user_id = owner`.
      const nonOwner = isNonOwnerUser(userId);
      if (nonOwner || legacyCanonicalIngestEnabled(userId)) {
        return saveLegacyCapture(payload, { db: getServiceSupabase(), userId });
      }
      // Do not acknowledge new legacy writes when their consumer is retired.
      // This check precedes database construction, extraction and paid enrichment.
      // Canonical dispatch above is independent and never falls back here.
      const consumer = legacyKnowledgeConsumerState();
      if (!consumer.active) {
        const code = consumer.code === "LEGACY_KNOWLEDGE_RETIRED"
          ? "KNOWLEDGE_INGEST_PAUSED" : consumer.code;
        return { error: code, code, statusCode: 503 };
      }
      // Legacy-channel saves with a body take the canonical channel import (same shape as IMA),
      // so Brain, translation and scoring can use them. Bookmarks, overwrite/ask and a database
      // without the migration fall back to the legacy path below. A retired legacy
      // consumer pauses both, before any database access (checked above).
      let preExtracted;
      if (userId && channelImportEligible(payload)) {
        const imported = await importChannelArticle(payload, { db: getServiceSupabase(), userId });
        if (!imported.fallback) return imported;
        preExtracted = imported.extracted;
      }
      // The legacy writes below must never rewrite or re-point an item that already carries a
      // canonical body (overwrite, URL variants): the guard answers those saves instead.
      if (userId) {
        const guarded = await guardLegacySave(payload, { db: getServiceSupabase(), userId });
        if (guarded) return guarded;
      }
      const sb = userId ? getServiceSupabase() : null;
      const effScope = userId ? { userId, scopeReads: true } : scope;
      const repo = createKnowledgeRepository(effScope, { supabase: sb });
      const reviewRepo = sb ? createReviewRepository(sb) : null;
      const activityRepo = sb ? createActivityRepository(sb) : null;
      try {
        return await saveKnowledge(payload, {
          repo,
          reviewRepo,
          activityRepo,
          persistCanonical: (args) => persistCanonical(args, effScope),
          userId,
          // Defence in depth: the non-owner branch above never gets here, and the service re-derives
          // the gate from the environment if a caller forgets it.
          ownerSideEffects: !nonOwner,
          signal: context.signal,
          preExtracted,
        });
      } catch (error) {
        // An account behind the legacy write fence (PAK01) or a refused overwrite of an imported
        // item is a conflict for the caller, not a server error.
        if (error?.code === "PAK01") return refusal("KNOWLEDGE_CANONICAL_WRITE_REQUIRED");
        if (error?.code === "CANONICAL_OVERWRITE_UNSUPPORTED") return refusal("CANONICAL_OVERWRITE_UNSUPPORTED");
        throw error;
      }
    },
  };
}

export function createReviewService() {
  const repo = createReviewRepository(getServiceSupabase());

  return {
    enqueueKnowledge: (payload) => enqueueKnowledgeReview(payload, { repo }),
    listDue: (query) => listDueReviewItems(query, { repo }),
    resolve: (payload) => resolveReviewItem(payload, { repo }),
  };
}

export function createActivityService() {
  const repo = createActivityRepository(getServiceSupabase());
  return {
    append: (event) => repo.append(event),
    listRange: (query) => repo.listRange(query),
  };
}

export function createInboxService() {
  return {
    processGoal: (payload) => processInboxGoal(payload),
    pullItems: () => pullInboxItems(),
  };
}

export function createUnderstandActionService(scope = {}) {
  const legacy = {
    createSchedule: (data, context) => createUnderstoodSchedule(data, context),
    createGoal: (data, context) => createUnderstoodGoal(data, context),
    querySchedule: (data) => queryUnderstoodSchedule(data),
    queryGoals: (data) => queryUnderstoodGoals(data),
    update: (data, today, deps) => handleUnderstoodUpdate(data, today, deps),
    delete: (data, today, deps) => handleUnderstoodDelete(data, today, deps),
    correct: (data, memory, deps) => handleUnderstoodCorrection(data, memory, deps),
    moveScheduleToGoal: (pageId, deps) => moveUnderstoodScheduleToGoal(pageId, deps),
    moveGoalToSchedule: (pageId, deps) => moveUnderstoodGoalToSchedule(pageId, deps),
  };
  if (!isCanonicalEnabled() || !scope.userId) return legacy;

  const strictScope = { userId: scope.userId, scopeReads: true };
  const deps = {
    goalService: {
      list: () => listCanonicalGoals(strictScope),
      create: (data) => createCanonicalGoal(data, strictScope),
      update: (id, data) => updateCanonicalGoal(id, data, strictScope),
    },
    scheduleService: {
      list: (query) => listCanonicalSchedule(query, strictScope),
      create: (data) => createCanonicalSchedule(data, strictScope),
      update: (id, data) => updateCanonicalSchedule(id, data, strictScope),
    },
    taskService: {
      list: (query) => listTasks(query, strictScope),
      create: (data) => createTask(data, strictScope),
      update: (id, data) => updateTask(id, data, strictScope),
    },
    reviewService: {
      list: (query) => listReviews(query, strictScope),
      upsert: (data) => upsertReview(data, strictScope),
    },
  };
  const run = (command) => executeLifeCommand({
    version: 1,
    source: "agent",
    data: {},
    query: {},
    ...command,
  }, deps);
  return createUnderstandLifeCommandService(run, legacy);
}

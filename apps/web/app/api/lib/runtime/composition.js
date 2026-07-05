import { generateDigestOnSave } from "../knowledge/supabase.js";
import { persistCanonical } from "../knowledge/canonical-store.js";
import { extractAndStoreGrains } from "../knowledge/grain-store.js";
import { createKnowledgeRepository } from "../repositories/knowledge-supabase.js";
import { createNotionGoalRepository } from "../repositories/notion-goals.js";
import { createNotionScheduleRepository } from "../repositories/notion-schedule.js";
import { pullInboxItems, processInboxGoal } from "../services/inbox.js";
import { saveKnowledge } from "../services/knowledge-save.js";
import { createGoal, listGoals, updateGoal } from "../services/goals.js";
import { createScheduleItem, listScheduleItems, updateScheduleItem } from "../services/schedule.js";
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

export function createKnowledgeService(scope = {}) {
  const repo = createKnowledgeRepository(scope);

  return {
    save: (payload) =>
      saveKnowledge(payload, {
        repo,
        generateDigestOnSave: (args) => generateDigestOnSave(args, scope),
        persistCanonical: (args) => persistCanonical(args, scope),
        enrichGrains: (args) => extractAndStoreGrains(args, scope),
      }),
  };
}

export function createInboxService() {
  return {
    processGoal: (payload) => processInboxGoal(payload),
    pullItems: () => pullInboxItems(),
  };
}

export function createUnderstandActionService() {
  return {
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
}

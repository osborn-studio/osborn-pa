import { shanghaiToday } from "../notion.js";
import { createNotionGoalRepository } from "../repositories/notion-goals.js";

export async function listGoals(deps = {}) {
  const repo = deps.repo || createNotionGoalRepository();
  return repo.list();
}

export async function createGoal(payload, deps = {}) {
  const repo = deps.repo || createNotionGoalRepository();

  try {
    return await repo.create(payload);
  } catch (err) {
    if (err?.status === 429) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      return repo.create(payload);
    }
    throw err;
  }
}

export async function updateGoal(pageId, payload, deps = {}) {
  const repo = deps.repo || createNotionGoalRepository();
  const fields = { ...payload };

  if (fields.done === true && fields.doneAt === undefined) {
    fields.doneAt = shanghaiToday();
  }
  if (fields.done === false && fields.doneAt === undefined) {
    fields.doneAt = null;
  }

  if (Object.keys(fields).length === 0) {
    return { error: "没有可更新的字段", statusCode: 400 };
  }

  return repo.update(pageId, fields);
}

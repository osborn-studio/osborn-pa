import { createNotionScheduleRepository } from "../repositories/notion-schedule.js";

function toNotionCategory(category) {
  return category ? category[0].toUpperCase() + category.slice(1) : category;
}

export async function listScheduleItems(query, deps = {}) {
  const repo = deps.repo || createNotionScheduleRepository();
  return repo.listByDate(query);
}

export async function createScheduleItem(payload, deps = {}) {
  const repo = deps.repo || createNotionScheduleRepository();
  return repo.create({
    title: payload.title,
    date: payload.date,
    timeStart: payload.timeStart || null,
    timeEnd: payload.timeEnd || null,
    category: toNotionCategory(payload.category),
    done: false,
    notes: payload.notes || "",
  });
}

export async function updateScheduleItem(pageId, payload, deps = {}) {
  const repo = deps.repo || createNotionScheduleRepository();
  const fields = {
    ...payload,
    ...(payload.category ? { category: toNotionCategory(payload.category) } : {}),
    ...(payload.timeStart === undefined ? {} : { timeStart: payload.timeStart }),
    ...(payload.timeEnd === undefined ? {} : { timeEnd: payload.timeEnd }),
  };

  if (Object.keys(fields).length === 0) {
    return { error: "没有可更新的字段", statusCode: 400 };
  }

  return repo.update(pageId, fields);
}

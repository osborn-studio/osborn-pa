import { assertRepositoryContract } from "@osborn-pa/domain";
import { getNotion, shanghaiToday } from "../notion.js";

export const SCHEDULE_REQUIRED_SCHEMA = {
  Title: "title",
  Date: "date",
  TimeStart: "rich_text",
  TimeEnd: "rich_text",
  Category: "select",
  Done: "checkbox",
  Notes: "rich_text",
};

export const SCHEDULE_VALID_CATEGORIES = ["Work", "Event", "Family"];

export function mapSchedulePage(page) {
  const p = page.properties;
  return {
    id: page.id,
    title: p.Title?.title?.[0]?.plain_text || "",
    date: p.Date?.date?.start || null,
    timeStart: p.TimeStart?.rich_text?.[0]?.plain_text || null,
    timeEnd: p.TimeEnd?.rich_text?.[0]?.plain_text || null,
    category: p.Category?.select?.name || "Work",
    done: p.Done?.checkbox || false,
    notes: p.Notes?.rich_text?.[0]?.plain_text || "",
    createdAt: page.created_time?.slice(0, 10) || shanghaiToday(),
  };
}

export function buildScheduleProperties(fields) {
  const props = {};
  if (fields.title !== undefined) props.Title = { title: [{ text: { content: fields.title } }] };
  if (fields.date !== undefined) props.Date = fields.date ? { date: { start: fields.date } } : { date: null };
  if (fields.timeStart !== undefined) props.TimeStart = { rich_text: fields.timeStart ? [{ text: { content: fields.timeStart } }] : [] };
  if (fields.timeEnd !== undefined) props.TimeEnd = { rich_text: fields.timeEnd ? [{ text: { content: fields.timeEnd } }] : [] };
  if (fields.category !== undefined) props.Category = fields.category ? { select: { name: fields.category } } : { select: null };
  if (fields.done !== undefined) props.Done = { checkbox: fields.done };
  if (fields.notes !== undefined) props.Notes = { rich_text: fields.notes ? [{ text: { content: fields.notes } }] : [] };
  return props;
}

export function createNotionScheduleRepository() {
  const notion = getNotion("NOTION_SCHEDULE_DATABASE_ID");

  const repo = {
    requiredSchema: SCHEDULE_REQUIRED_SCHEMA,
    validCategories: SCHEDULE_VALID_CATEGORIES,
    listByDate: async ({ date, from, to }) => {
      const filter = (from && to)
        ? { and: [
            { property: "Date", date: { on_or_after: from } },
            { property: "Date", date: { on_or_before: to } },
          ] }
        : { property: "Date", date: { equals: date || shanghaiToday() } };

      const res = await notion.client.databases.query({
        database_id: notion.dbId,
        filter,
        sorts: [
          { property: "Date", direction: "ascending" },
          { property: "TimeStart", direction: "ascending" },
        ],
      });
      return res.results.map(mapSchedulePage);
    },
    listByGoalId: async (goalId) => {
      const res = await notion.client.databases.query({
        database_id: notion.dbId,
        filter: {
          property: "Notes",
          rich_text: { contains: `"goal_id": "${goalId}"` },
        },
        sorts: [
          { property: "Date", direction: "ascending" },
          { property: "TimeStart", direction: "ascending" },
        ],
      });
      return res.results.map(mapSchedulePage);
    },
    create: async (fields) => {
      const page = await notion.client.pages.create({
        parent: { database_id: notion.dbId },
        properties: buildScheduleProperties(fields),
      });
      return mapSchedulePage(page);
    },
    update: async (pageId, fields) => {
      const page = await notion.client.pages.update({
        page_id: pageId,
        properties: buildScheduleProperties(fields),
      });
      return mapSchedulePage(page);
    },
    remove: async (pageId) => {
      const page = await notion.client.pages.update({
        page_id: pageId,
        archived: true,
      });
      return mapSchedulePage(page);
    },
  };

  return assertRepositoryContract("schedule", repo);
}

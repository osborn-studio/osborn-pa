import { assertRepositoryContract } from "@osborn-pa/domain";
import { getNotion, shanghaiToday } from "../notion.js";

export const GOALS_REQUIRED_SCHEMA = {
  Name: "title",
  Column: "select",
  Done: "checkbox",
  DoneAt: "date",
  Archived: "checkbox",
  ArchivedAt: "date",
  Source: "select",
  Note: "rich_text",
  Status: "select",
  Color: "select",
};

export const GOAL_VALID_COLUMNS = [
  "inbox",
  "today",
  "tomorrow",
  "this_week",
  "next_week",
  "this_month",
  "next_month",
  "this_year",
  "lifetime",
];

export function mapGoalPage(page) {
  const p = page.properties;
  return {
    id: page.id,
    text: p.Name?.title?.[0]?.plain_text || "",
    column: p.Column?.select?.name || "today",
    done: p.Done?.checkbox || false,
    doneAt: p.DoneAt?.date?.start || null,
    archived: p.Archived?.checkbox || false,
    archivedAt: p.ArchivedAt?.date?.start || null,
    source: p.Source?.select?.name || "manual",
    note: p.Note?.rich_text?.[0]?.plain_text || "",
    status: p.Status?.select?.name || "todo",
    labelName: p.Label?.rich_text?.[0]?.plain_text || "",
    labelColor: p.Color?.select?.name || null,
    color: p.Color?.select?.name || null,
    createdAt: page.created_time?.slice(0, 10) || shanghaiToday(),
  };
}

export function buildGoalProperties(fields) {
  const props = {};
  if (fields.text !== undefined) props.Name = { title: [{ text: { content: fields.text } }] };
  if (fields.column !== undefined) props.Column = { select: { name: fields.column } };
  if (fields.done !== undefined) props.Done = { checkbox: fields.done };
  if (fields.doneAt !== undefined) props.DoneAt = fields.doneAt ? { date: { start: fields.doneAt } } : { date: null };
  if (fields.archived !== undefined) props.Archived = { checkbox: fields.archived };
  if (fields.archivedAt !== undefined) props.ArchivedAt = fields.archivedAt ? { date: { start: fields.archivedAt } } : { date: null };
  if (fields.source !== undefined) props.Source = { select: { name: fields.source } };
  if (fields.note !== undefined) props.Note = { rich_text: fields.note ? [{ text: { content: fields.note } }] : [] };
  if (fields.status !== undefined) props.Status = fields.status ? { select: { name: fields.status } } : { select: null };
  if (fields.labelName !== undefined) props.Label = { rich_text: fields.labelName ? [{ text: { content: fields.labelName } }] : [] };
  if (fields.labelColor !== undefined) props.Color = fields.labelColor ? { select: { name: fields.labelColor } } : { select: null };
  if (fields.color !== undefined && fields.labelColor === undefined) props.Color = fields.color ? { select: { name: fields.color } } : { select: null };
  return props;
}

export function createNotionGoalRepository() {
  const notion = getNotion("NOTION_GOALS_DATABASE_ID");

  const repo = {
    requiredSchema: GOALS_REQUIRED_SCHEMA,
    validColumns: GOAL_VALID_COLUMNS,
    list: async () => {
      const pages = [];
      let cursor = undefined;
      do {
        const res = await notion.client.databases.query({
          database_id: notion.dbId,
          start_cursor: cursor,
          page_size: 100,
          sorts: [{ timestamp: "created_time", direction: "ascending" }],
        });
        pages.push(...res.results);
        cursor = res.has_more ? res.next_cursor : undefined;
      } while (cursor);
      return pages.map(mapGoalPage);
    },
    get: async (pageId) => {
      const page = await notion.client.pages.retrieve({ page_id: pageId });
      return mapGoalPage(page);
    },
    create: async (fields) => {
      const page = await notion.client.pages.create({
        parent: { database_id: notion.dbId },
        properties: buildGoalProperties(fields),
      });
      return mapGoalPage(page);
    },
    update: async (pageId, fields) => {
      const page = await notion.client.pages.update({
        page_id: pageId,
        properties: buildGoalProperties(fields),
      });
      return mapGoalPage(page);
    },
    archive: async (pageId) => {
      const page = await notion.client.pages.update({
        page_id: pageId,
        properties: buildGoalProperties({ archived: true, archivedAt: shanghaiToday() }),
      });
      return mapGoalPage(page);
    },
  };

  return assertRepositoryContract("goal", repo);
}

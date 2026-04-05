import { getNotion, shanghaiToday } from "../notion.js";

function isDryRun(context) {
  return context?.dry_run === true;
}

async function checkDuplicateSchedule(notion, title, date) {
  try {
    const res = await notion.client.databases.query({
      database_id: notion.dbId,
      filter: {
        and: [
          { property: "Date", date: { equals: date } },
          { property: "Title", title: { equals: title } },
        ],
      },
      page_size: 1,
    });
    return res.results[0]?.id || null;
  } catch (err) {
    console.warn("[understand] 去重查询失败，继续创建:", err.message);
    return null;
  }
}

async function checkDuplicateGoal(notion, text) {
  try {
    const res = await notion.client.databases.query({
      database_id: notion.dbId,
      filter: {
        and: [
          { property: "Name", title: { equals: text } },
          { property: "Archived", checkbox: { equals: false } },
        ],
      },
      page_size: 1,
    });
    return res.results[0]?.id || null;
  } catch (err) {
    console.warn("[understand] 目标去重查询失败:", err.message);
    return null;
  }
}

function mapScheduleQueryResult(page) {
  return {
    id: page.id,
    title: page.properties.Title?.title?.[0]?.plain_text || "",
    date: page.properties.Date?.date?.start || null,
    timeStart: page.properties.TimeStart?.rich_text?.[0]?.plain_text || null,
    timeEnd: page.properties.TimeEnd?.rich_text?.[0]?.plain_text || null,
    category: page.properties.Category?.select?.name || "Work",
    done: page.properties.Done?.checkbox || false,
  };
}

function mapGoalQueryResult(page) {
  return {
    id: page.id,
    text: page.properties.Name?.title?.[0]?.plain_text || "",
    column: page.properties.Column?.select?.name || "today",
    done: page.properties.Done?.checkbox || false,
  };
}

export async function createUnderstoodSchedule(data, context, deps = {}) {
  if (isDryRun(context)) return "dry-run-schedule";

  const notion = deps.scheduleNotion || getNotion("NOTION_SCHEDULE_DATABASE_ID");
  if (!notion) throw new Error("Notion Schedule DB 未配置");

  const existingId = await checkDuplicateSchedule(notion, data.title, data.date);
  if (existingId) {
    console.log(`[understand] 去重：「${data.title}」(${data.date}) 已存在，跳过创建`);
    return existingId;
  }

  const properties = {
    Title: { title: [{ text: { content: data.title } }] },
    Date: { date: { start: data.date } },
    Category: { select: { name: data.category || "Event" } },
    Done: { checkbox: false },
    ...(data.timeStart ? { TimeStart: { rich_text: [{ text: { content: data.timeStart } }] } } : {}),
    ...(data.timeEnd ? { TimeEnd: { rich_text: [{ text: { content: data.timeEnd } }] } } : {}),
    ...(data.notes ? { Notes: { rich_text: [{ text: { content: data.notes } }] } } : {}),
  };

  const page = await notion.client.pages.create({
    parent: { database_id: notion.dbId },
    properties,
  });
  return page.id;
}

export async function createUnderstoodGoal(data, context, deps = {}) {
  if (isDryRun(context)) return "dry-run-goal";

  const notion = deps.goalNotion || getNotion("NOTION_GOALS_DATABASE_ID");
  if (!notion) throw new Error("Notion Goals DB 未配置");

  const existingId = await checkDuplicateGoal(notion, data.text);
  if (existingId) {
    console.log(`[understand] 去重：目标「${data.text}」已存在，跳过创建`);
    return existingId;
  }

  const properties = {
    Name: { title: [{ text: { content: data.text } }] },
    Column: { select: { name: data.column || "today" } },
    Done: { checkbox: false },
    Archived: { checkbox: false },
    Source: { select: { name: "osb" } },
    ...(data.note ? { Note: { rich_text: [{ text: { content: data.note } }] } } : {}),
  };

  const page = await notion.client.pages.create({
    parent: { database_id: notion.dbId },
    properties,
  });
  return page.id;
}

export async function queryUnderstoodSchedule(data, deps = {}) {
  const notion = deps.scheduleNotion || getNotion("NOTION_SCHEDULE_DATABASE_ID");
  if (!notion) return [];

  const date = data.date || shanghaiToday();
  const res = await notion.client.databases.query({
    database_id: notion.dbId,
    filter: { property: "Date", date: { equals: date } },
    sorts: [{ property: "TimeStart", direction: "ascending" }],
  });

  return res.results.map(mapScheduleQueryResult);
}

export async function queryUnderstoodGoals(data, deps = {}) {
  const notion = deps.goalNotion || getNotion("NOTION_GOALS_DATABASE_ID");
  if (!notion) return [];

  const column = data.range || "today";
  const res = await notion.client.databases.query({
    database_id: notion.dbId,
    filter: {
      and: [
        { property: "Column", select: { equals: column } },
        { property: "Archived", checkbox: { equals: false } },
      ],
    },
    sorts: [{ timestamp: "created_time", direction: "ascending" }],
  });

  return res.results.map(mapGoalQueryResult);
}

async function applyUnderstoodUpdate(target, changes, deps = {}) {
  const notion = target.db === "schedule"
    ? (deps.scheduleNotion || getNotion("NOTION_SCHEDULE_DATABASE_ID"))
    : (deps.goalNotion || getNotion("NOTION_GOALS_DATABASE_ID"));
  if (!notion) throw new Error("Notion DB 未配置");

  const properties = {};
  if (target.db === "schedule") {
    if (changes.date) properties.Date = { date: { start: changes.date } };
    if (changes.timeStart) properties.TimeStart = { rich_text: [{ text: { content: changes.timeStart } }] };
    if (changes.timeEnd) properties.TimeEnd = { rich_text: [{ text: { content: changes.timeEnd } }] };
    if (changes.title) properties.Title = { title: [{ text: { content: changes.title } }] };
    if (changes.category) properties.Category = { select: { name: changes.category } };
  } else {
    if (changes.text) properties.Name = { title: [{ text: { content: changes.text } }] };
    if (changes.column) properties.Column = { select: { name: changes.column } };
  }

  if (Object.keys(properties).length === 0) {
    return { action_taken: "更新", reply: `找到「${target.title}」，但没有需要修改的字段。请说明要改什么？` };
  }

  await notion.client.pages.update({ page_id: target.id, properties });
  const changeDesc = Object.entries(changes).map(([k, v]) => `${k}→${v}`).join("，");
  return { action_taken: "更新", reply: `已更新「${target.title}」：${changeDesc}` };
}

async function archiveUnderstoodPage(target, deps = {}) {
  const notion = deps.scheduleNotion || getNotion("NOTION_SCHEDULE_DATABASE_ID");
  if (!notion) throw new Error("Notion Schedule DB 未配置");

  await notion.client.pages.update({
    page_id: target.id,
    archived: true,
  });

  const time = target.timeStart ? ` ${target.timeStart}` : "";
  return { action_taken: "删除", reply: `已取消「${target.title}」(${target.date}${time})，如需恢复可在 Notion 中找回。` };
}

export async function handleUnderstoodUpdate(data, today, deps = {}) {
  const searchDate = data.search_date || today;
  const keyword = data.search_keyword || "";
  const semanticMatch = deps.semanticMatch;

  const schedules = await queryUnderstoodSchedule({ date: searchDate }, deps);
  const goals = await queryUnderstoodGoals({ range: "today" }, deps);

  const allCandidates = [
    ...schedules.map((schedule) => ({ ...schedule, db: "schedule" })),
    ...goals.map((goal) => ({ ...goal, title: goal.text, db: "goal" })),
  ];

  if (allCandidates.length === 0) {
    return { action_taken: "更新", reply: `没有找到 ${searchDate} 的相关条目，要新建一个吗？` };
  }

  let matches = allCandidates;
  if (keyword) {
    matches = allCandidates.filter((candidate) => candidate.title.includes(keyword));
    if (matches.length === 0) matches = allCandidates;
  }

  if (matches.length === 1) {
    return applyUnderstoodUpdate(matches[0], data.changes || {}, deps);
  }

  if (keyword && matches.length > 1 && semanticMatch) {
    const llmMatch = await semanticMatch(keyword, matches);
    if (llmMatch) {
      return applyUnderstoodUpdate(llmMatch, data.changes || {}, deps);
    }
  }

  const list = matches.map((candidate, index) => {
    const time = candidate.timeStart ? ` ${candidate.timeStart}` : "";
    return `${index + 1}) ${candidate.title}${time}`;
  }).join("\n");
  return { action_taken: "更新-待选择", reply: `找到 ${matches.length} 个匹配：\n${list}\n请告诉我改哪个？` };
}

export async function handleUnderstoodDelete(data, today, deps = {}) {
  const searchDate = data.search_date || today;
  const keyword = data.search_keyword || "";
  const semanticMatch = deps.semanticMatch;

  const schedules = await queryUnderstoodSchedule({ date: searchDate }, deps);
  let matches = schedules;
  if (keyword) {
    matches = schedules.filter((schedule) => schedule.title.includes(keyword));
    if (matches.length === 0) matches = schedules;
  }

  if (matches.length === 0) {
    return { action_taken: "删除", reply: `没有找到 ${searchDate} 的相关日程。` };
  }

  if (matches.length === 1) {
    return archiveUnderstoodPage(matches[0], deps);
  }

  if (keyword && matches.length > 1 && semanticMatch) {
    const llmMatch = await semanticMatch(keyword, matches);
    if (llmMatch) return archiveUnderstoodPage(llmMatch, deps);
  }

  const list = matches.map((candidate, index) => `${index + 1}) ${candidate.title}`).join("\n");
  return { action_taken: "删除-待选择", reply: `找到 ${matches.length} 个匹配：\n${list}\n要取消哪个？` };
}

function mapScheduleDateToGoalColumn(date, today = shanghaiToday()) {
  const diffDays = Math.round((new Date(date) - new Date(today)) / 86400000);
  if (diffDays <= 0) return "today";
  if (diffDays === 1) return "tomorrow";
  if (diffDays <= 7) return "this_week";
  if (diffDays <= 14) return "next_week";
  if (diffDays <= 30) return "this_month";
  return "this_year";
}

function mapGoalColumnToScheduleDate(column, today = shanghaiToday()) {
  const todayDate = new Date(`${today}T12:00:00+08:00`);
  if (column === "tomorrow") {
    const d = new Date(todayDate);
    d.setDate(d.getDate() + 1);
    return d.toISOString().slice(0, 10);
  }
  if (column === "this_week") {
    const d = new Date(todayDate);
    d.setDate(d.getDate() + ((5 - d.getDay() + 7) % 7 || 7));
    return d.toISOString().slice(0, 10);
  }
  return today;
}

export async function moveUnderstoodScheduleToGoal(pageId, deps = {}) {
  const scheduleNotion = deps.scheduleNotion || getNotion("NOTION_SCHEDULE_DATABASE_ID");
  const goalNotion = deps.goalNotion || getNotion("NOTION_GOALS_DATABASE_ID");
  if (!scheduleNotion || !goalNotion) throw new Error("Notion DB 未配置");

  const page = await scheduleNotion.client.pages.retrieve({ page_id: pageId });
  const properties = page.properties;
  const title = properties.Title?.title?.[0]?.plain_text || "";
  const date = properties.Date?.date?.start || shanghaiToday();
  const notes = properties.Notes?.rich_text?.[0]?.plain_text || "";
  const column = mapScheduleDateToGoalColumn(date);

  let newPageId;
  try {
    const newPage = await goalNotion.client.pages.create({
      parent: { database_id: goalNotion.dbId },
      properties: {
        Name: { title: [{ text: { content: title } }] },
        Column: { select: { name: column } },
        Done: { checkbox: false },
        Archived: { checkbox: false },
        Source: { select: { name: "osb" } },
        ...(notes ? { Note: { rich_text: [{ text: { content: notes } }] } } : {}),
      },
    });
    newPageId = newPage.id;
  } catch (err) {
    return { action_taken: "纠正", reply: `纠正失败（创建目标出错）：${err.message}` };
  }

  try {
    await scheduleNotion.client.pages.update({ page_id: pageId, archived: true });
  } catch (err) {
    console.error("[correction] archive 失败，回滚新目标:", err.message);
    try {
      await goalNotion.client.pages.update({ page_id: newPageId, archived: true });
    } catch (rollbackErr) {
      console.error("[correction] 回滚也失败:", rollbackErr.message);
    }
    return { action_taken: "纠正", reply: `纠正失败（归档原日程出错，已回滚）：${err.message}` };
  }

  const columnLabels = {
    today: "今日",
    tomorrow: "明日",
    this_week: "本周",
    next_week: "下周",
    this_month: "本月",
    this_year: "今年",
  };
  return { action_taken: "纠正", pageId: newPageId, reply: `已纠正：「${title}」从日程移入${columnLabels[column] || ""}目标` };
}

export async function moveUnderstoodGoalToSchedule(pageId, deps = {}) {
  const goalNotion = deps.goalNotion || getNotion("NOTION_GOALS_DATABASE_ID");
  const scheduleNotion = deps.scheduleNotion || getNotion("NOTION_SCHEDULE_DATABASE_ID");
  if (!goalNotion || !scheduleNotion) throw new Error("Notion DB 未配置");

  const page = await goalNotion.client.pages.retrieve({ page_id: pageId });
  const properties = page.properties;
  const title = properties.Name?.title?.[0]?.plain_text || "";
  const column = properties.Column?.select?.name || "today";
  const notes = properties.Note?.rich_text?.[0]?.plain_text || "";
  const date = mapGoalColumnToScheduleDate(column);

  let newPageId;
  try {
    const newPage = await scheduleNotion.client.pages.create({
      parent: { database_id: scheduleNotion.dbId },
      properties: {
        Title: { title: [{ text: { content: title } }] },
        Date: { date: { start: date } },
        TimeStart: { rich_text: [{ text: { content: "09:00" } }] },
        TimeEnd: { rich_text: [{ text: { content: "10:00" } }] },
        Category: { select: { name: "Work" } },
        Done: { checkbox: false },
        ...(notes ? { Notes: { rich_text: [{ text: { content: notes } }] } } : {}),
      },
    });
    newPageId = newPage.id;
  } catch (err) {
    return { action_taken: "纠正", reply: `纠正失败（创建日程出错）：${err.message}` };
  }

  try {
    await goalNotion.client.pages.update({
      page_id: pageId,
      properties: {
        Archived: { checkbox: true },
        ArchivedAt: { date: { start: shanghaiToday() } },
      },
    });
  } catch (err) {
    console.error("[correction] archive 失败，回滚新日程:", err.message);
    try {
      await scheduleNotion.client.pages.update({ page_id: newPageId, archived: true });
    } catch (rollbackErr) {
      console.error("[correction] 回滚也失败:", rollbackErr.message);
    }
    return { action_taken: "纠正", reply: `纠正失败（归档原目标出错，已回滚）：${err.message}` };
  }

  return { action_taken: "纠正", pageId: newPageId, reply: `已纠正：「${title}」从目标移入日程（${date} 09:00）` };
}

export async function handleUnderstoodCorrection(data, memory, deps = {}) {
  if (!memory?.length) {
    return { action_taken: "纠正", reply: "没有找到上一条操作记录，请直接告诉我要做什么。" };
  }

  if (data.correction_type !== "reclassify") {
    return { action_taken: "纠正", reply: "明白了，请告诉我正确的信息，我来修改。" };
  }

  const lastAssistant = [...memory].reverse().find((message) =>
    message.role === "assistant" && message.content.includes("[page_id:")
  );
  if (!lastAssistant) {
    return { action_taken: "纠正", reply: "没有找到上一条创建记录，请直接告诉我要做什么。" };
  }

  const pageIdMatch = lastAssistant.content.match(/\[page_id:([^\]]+)\]/);
  const typeMatch = lastAssistant.content.match(/\[type:([^\]]+)\]/);
  if (!pageIdMatch) {
    return { action_taken: "纠正", reply: "无法定位上一条记录，请直接重新说一遍。" };
  }

  const oldPageId = pageIdMatch[1];
  const oldType = typeMatch?.[1];
  if (oldType === "schedule") {
    return moveUnderstoodScheduleToGoal(oldPageId, deps);
  }
  if (oldType === "goal") {
    return moveUnderstoodGoalToSchedule(oldPageId, deps);
  }

  return { action_taken: "纠正", reply: "上一条操作类型无法识别，请直接告诉我要做什么。" };
}

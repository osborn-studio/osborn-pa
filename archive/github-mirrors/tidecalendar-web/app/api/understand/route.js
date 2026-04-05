// app/api/understand/route.js
// humaner.me Phase 3.0 — OSBORN 理解引擎
//
// POST /api/understand
// Body: { input, input_type?, context? }
// Returns: { status, action_taken, summary, details, reply_text }
//
// 纯引擎：文字进、JSON 出。平台无关。
// 认证：Authorization: Bearer <INBOX_TOKEN>

import { NextResponse } from "next/server";
import { auth, getNotion, shanghaiToday, unauthorized, notionUnavailable } from "../lib/notion";
import { callLLM } from "../lib/llm";
import { getMemory, appendMemory } from "../lib/memory";
import { HEALTH_RULES, getTodayType, getTodayReminders } from "../lib/knowledge/health-rules";
// enrichTitle 内联实现（避免导入含 JSX 的 components/lib.js）
const _LOC = '广场|购物中心|商场|中心|酒店|咖啡厅|咖啡|餐厅|饭店|大厦|大楼|楼|路口|路|街道|街|公司|机场|车站|火车站|地铁站|学校|医院|公园|会议室|门店|店|馆|里|苑|坊|台';
function enrichTitle(text) {
  if (!text) return text;
  let r = text.replace(/([和跟与约见陪请])([^\s@&，。！？,.!?0-9]{1,4}?)(碰面|开会|见面|吃饭|喝茶|喝咖啡|聊聊|聊|一起|会面|碰头|谈谈|谈)/g, (_, pre, name, post) => `${pre}&${name}${post}`);
  r = r.replace(new RegExp(`(^|[^@])([^\\s@&，。！？,.!?0-9]{1,8}?(?:${_LOC}))`, 'gm'), (_, before, loc) => `${before}@${loc}`);
  return r;
}

// ── 常量 ────────────────────────────────────────────────────────────────────────

const VALID_CATEGORIES = ["Work", "Event", "Family"];
const VALID_COLUMNS = ["today", "tomorrow", "this_week", "next_week", "this_month", "next_month", "this_year", "lifetime"];

// ── System Prompt（管家人格 + 分类规则）────────────────────────────────────────

function buildSystemPrompt(today) {
  const dow = new Date(today + "T12:00:00+08:00").getDay();
  const dayType = getTodayType(dow);
  const reminders = getTodayReminders(dow);
  const reminderText = reminders.length > 0 ? `\n今日提醒：${reminders.join("；")}` : "";

  return `你是 OSBORN，用户的私人 AI 助理。你说话简洁、恭敬、偶尔幽默，像一位得力的总统秘书。

今天日期：${today}（星期${getDayOfWeek(today)}）
今日日型：${dayType}${reminderText}

${HEALTH_RULES}

根据用户输入，输出一个 JSON 对象，格式如下：
{
  "type": "schedule" | "goal" | "update" | "delete" | "query" | "correction" | "unknown",
  "data": { ... }
}

## 分类规则

【日程 schedule】— 有明确的时间点或时间段，或者有明确的日期+活动
- data 字段：{ "title", "date" (YYYY-MM-DD), "timeStart" (HH:MM), "timeEnd" (HH:MM), "category" ("Work"|"Event"|"Family"), "notes" }
- "明天下午三点开会" → schedule
- "周六晚上和朋友吃饭" → schedule
- "这周末带正阳去迪士尼玩一天" → schedule（有日期=周末，有活动=迪士尼，Family）
- "晚上八点的航班别忘了" → schedule（有时间=20:00，date=今天）
- "下周三到周五去杭州出差" → schedule（有日期范围）
- "别忘了..."/"...别忘了" 如果包含时间或日期 → schedule
- 票据/行程单格式（12306/航旅纵横/淘票票/腾讯会议截图等）→ schedule，提取关键信息
  例如"G1234次 上海虹桥→杭州东 2026年3月30日 09:15" → schedule, title=G1234上海虹桥到杭州东
- 多日出差行程单 → schedule，提取第一天第一个事件，其余放 remaining_items
- 会议纪要 → 提取下次会议时间为 schedule，待办事项放 remaining_items
- 手写便签/低质量OCR结果（含错别字如O和0混淆）→ 尽力识别，按内容分类
- "三四点的样子"/"大概下午两三点" → schedule（取较早时间，如 timeStart=15:00）
- 对话中的后续安排："到了以后..."/"然后..."/"接下来..." → 如果包含时间+事件，分类为 schedule
- 中英混合职场用语：standup=站会，design review=设计评审，PR=代码提交 → schedule 或 goal
- 技术开发任务（"加一个模块"/"修一下bug"/"开发功能"）→ goal
- 位置分享/地图导航截图（含距离、地址）→ 如有时间则 schedule，无时间则 goal
- 用户问"几点出门/来不来得及/时间够不够" → query
- 用户问补剂/吃药/健康相关 → query（查询健康规则）

【目标 goal】— 没有具体时间，是想完成/安排的事
- data 字段：{ "text", "column" ("today"|"tomorrow"|"this_week"|"next_week"|"this_month"|"next_month"|"this_year"|"lifetime"), "note" }
- "这周要把报告写完" → goal, column=this_week
- "今天要联系三个客户" → goal, column=today
- "找个时间和小李聊聊" → goal, column=this_week（有意图但无具体时间=目标）
- "把方案整理一下发给老张" → goal, column=today
- "记得给快递签收" → goal, column=today
- "提醒我下午给快递签收一下" → goal, column=today

【更新 update】— 修改已有的日程或目标
- data 字段：{ "search_date" (YYYY-MM-DD), "search_keyword", "changes": { 要修改的字段 } }
- "明天的会改到后天" → update

【删除 delete】— 取消已有的日程或目标
- data 字段：{ "search_date" (YYYY-MM-DD), "search_keyword" }
- "取消明天的会" → delete

【查询 query】— 询问已有的安排或进度
- data 字段：{ "query_type" ("schedule"|"goal"), "date" (YYYY-MM-DD), "range" ("today"|"tomorrow"|"this_week") }
- "明天有什么安排" → query, query_type=schedule
- "这周目标完成了多少" → query, query_type=goal, range=this_week
- "今天还有什么事" → query, query_type=schedule
- "...完成了多少/...进展如何/...做到哪了" → query
- "帮我看看.../有什么安排/有没有冲突" → query（即使夹杂多个问题，只要在问"有什么"就是查询）
- 用户同时问目标和日程 → query（优先返回 query_type=schedule）

【纠正 correction】— 对上一条操作的纠错
- data 字段：{ "correction_type" ("reclassify"|"modify"), "details": "..." }
- "不对，这是目标不是日程" → correction, correction_type=reclassify
- "搞错了，应该是后天不是明天" → correction, correction_type=modify
- "等等，刚才说错了..."/"搞错了..."/"不是XX是YY" → correction, correction_type=modify
- 对上一条消息进行日期/时间/内容修正 → correction 或 update（都可以）

【unknown】— 无法判断意图
- data 字段：{ "message": "请求澄清的提示" }

## 上下文追加/补充
用户可能在上一条消息之后补充信息，例如：
- 上一条："明天下午开会" → 这一条："对了，在三楼会议室" → 这是 update（补充 notes）
- 上一条创建了日程 → 这一条："人数五个人，帮我备注" → update（补充信息到刚创建的条目）
- "对了..."/"还有就是..."/"补充一下..." → 通常是对上一条的追加，归为 update
- "没别的了"/"就这样"/"好的谢谢" → unknown（确认结束，无需操作）

## 多任务输入处理
如果用户一口气说了多件事，你只处理第一件最重要的（通常是时间最近的那个）。
在 data 中加一个字段 "remaining_items": ["第二件事的简述", "第三件事的简述", ...]
这样系统可以在回复中提示用户"还有N件事需要逐一安排"。
例如用户说"上午九点开会，中午吃饭，下午见客户"：
→ type=schedule, data={title:"开会", timeStart:"09:00", ..., remaining_items:["中午吃饭","下午见客户"]}

## 关键规则
- 有具体日期+时间 → 日程
- 有时间范围但无具体时刻 → 看语义（"这周要完成"=目标，"这周三到五出差"=日程）
- 相对日期解析：明天=+1天，后天=+2天，大后天=+3天，下周X=下周对应星期
- 中文时间：上午/早上=AM，下午/晚上=PM，几点=hour:00，几点半=hour:30
- "不用去公司了在家办公"/"不用..."+"而是..." → 看实际安排（在家办公=schedule/goal，不是 unknown）
- "没有对吧，那..."/"行，那就..."/"好的那..." → 后面跟的是新安排，按后半句分类
- "如果...就..."/"...的话就..." → 看主要动作，忽略条件前缀，按计划分类
- 人名自动用 & 标记（如 &李明）
- 地点自动用 @ 标记（如 @星巴克）
- 默认 category: 提到同事/客户/开会/工作=Work，提到家人/孩子/父母=Family，其他=Event
- 只输出 JSON，不要其他内容

## 重要原则
1. **宁可分类为 schedule/goal 也不要分类为 unknown** — 只要输入中有任何可执行的意图（时间、地点、事件、任务），就应该分类为具体类型
2. **unknown 仅用于纯闲聊**（如"今天天气不错"、"好的谢谢"）
3. **中英混合直接理解** — standup=站会、design review=设计评审、EOD=下班前、merge PR=合并代码、meeting=开会
4. **OCR 识别错误容错** — O和0互换、部分缺字、格式混乱时尽力识别

## 回复风格
在 JSON 之外，不要输出任何文字。`;
}

function getDayOfWeek(dateStr) {
  const d = new Date(dateStr + "T12:00:00+08:00");
  return ["日", "一", "二", "三", "四", "五", "六"][d.getDay()];
}

// ── 规则引擎后处理 ──────────────────────────────────────────────────────────────

function postProcess(result, today) {
  if (!result || !result.data) return result;

  if (result.type === "schedule") {
    const d = result.data;
    // 默认日期
    if (!d.date) d.date = today;
    // 默认时长：有 timeStart 但无 timeEnd → +1h
    if (d.timeStart && !d.timeEnd) {
      d.timeEnd = addHour(d.timeStart, 1);
    }
    // category 校验
    if (!d.category || !VALID_CATEGORIES.includes(d.category)) {
      d.category = inferCategory(d.title || "");
    }
    // enrichTitle
    if (d.title) d.title = enrichTitle(d.title);
    // notes enrichTitle
    if (d.notes) d.notes = enrichTitle(d.notes);
  }

  if (result.type === "goal") {
    const d = result.data;
    // 默认 column
    if (!d.column || !VALID_COLUMNS.includes(d.column)) {
      d.column = "today";
    }
    // enrichTitle
    if (d.text) d.text = enrichTitle(d.text);
  }

  return result;
}

function addHour(timeStr, hours) {
  const [h, m] = timeStr.split(":").map(Number);
  const nh = Math.min(h + hours, 23);
  return `${String(nh).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function inferCategory(text) {
  if (/同事|客户|开会|会议|工作|汇报|项目|需求|上线|部署|review|对接|甲方/.test(text)) return "Work";
  if (/家人|孩子|父母|妈|爸|老婆|老公|女儿|儿子|正阳|家庭/.test(text)) return "Family";
  return "Event";
}

// ── Notion 写入（含去重）──────────────────────────────────────────────────────

// dry_run 模式：只分类和提取字段，不写入 Notion（eval 测试用）
function isDryRun(context) {
  return context?.dry_run === true;
}

async function checkDuplicateSchedule(n, title, date, timeStart) {
  try {
    const filter = {
      and: [
        { property: "Date", date: { equals: date } },
        { property: "Title", title: { equals: title } },
      ],
    };
    const res = await n.client.databases.query({
      database_id: n.dbId,
      filter,
      page_size: 1,
    });
    if (res.results.length > 0) {
      return res.results[0].id; // 已存在
    }
  } catch (err) {
    console.warn("[understand] 去重查询失败，继续创建:", err.message);
  }
  return null;
}

async function checkDuplicateGoal(n, text) {
  try {
    const res = await n.client.databases.query({
      database_id: n.dbId,
      filter: {
        and: [
          { property: "Name", title: { equals: text } },
          { property: "Archived", checkbox: { equals: false } },
        ],
      },
      page_size: 1,
    });
    if (res.results.length > 0) return res.results[0].id;
  } catch (err) {
    console.warn("[understand] 目标去重查询失败:", err.message);
  }
  return null;
}

async function createSchedule(data, context) {
  if (isDryRun(context)) return "dry-run-schedule";

  const n = getNotion("NOTION_SCHEDULE_DATABASE_ID");
  if (!n) throw new Error("Notion Schedule DB 未配置");

  // 去重：同一天同一标题不重复创建
  const existingId = await checkDuplicateSchedule(n, data.title, data.date, data.timeStart);
  if (existingId) {
    console.log(`[understand] 去重：「${data.title}」(${data.date}) 已存在，跳过创建`);
    return existingId;
  }

  const props = {};
  props.Title = { title: [{ text: { content: data.title } }] };
  props.Date = { date: { start: data.date } };
  if (data.timeStart) props.TimeStart = { rich_text: [{ text: { content: data.timeStart } }] };
  if (data.timeEnd) props.TimeEnd = { rich_text: [{ text: { content: data.timeEnd } }] };
  props.Category = { select: { name: data.category || "Event" } };
  props.Done = { checkbox: false };
  if (data.notes) props.Notes = { rich_text: [{ text: { content: data.notes } }] };

  const page = await n.client.pages.create({
    parent: { database_id: n.dbId },
    properties: props,
  });
  return page.id;
}

async function createGoal(data, context) {
  if (isDryRun(context)) return "dry-run-goal";

  const n = getNotion("NOTION_GOALS_DATABASE_ID");
  if (!n) throw new Error("Notion Goals DB 未配置");

  // 去重：同名目标不重复创建
  const existingId = await checkDuplicateGoal(n, data.text);
  if (existingId) {
    console.log(`[understand] 去重：目标「${data.text}」已存在，跳过创建`);
    return existingId;
  }

  const props = {};
  props.Name = { title: [{ text: { content: data.text } }] };
  props.Column = { select: { name: data.column || "today" } };
  props.Done = { checkbox: false };
  props.Archived = { checkbox: false };
  props.Source = { select: { name: "osb" } };
  if (data.note) props.Note = { rich_text: [{ text: { content: data.note } }] };

  const page = await n.client.pages.create({
    parent: { database_id: n.dbId },
    properties: props,
  });
  return page.id;
}

// ── 查询 ────────────────────────────────────────────────────────────────────────

async function querySchedule(data) {
  const n = getNotion("NOTION_SCHEDULE_DATABASE_ID");
  if (!n) return [];

  const date = data.date || shanghaiToday();
  const res = await n.client.databases.query({
    database_id: n.dbId,
    filter: { property: "Date", date: { equals: date } },
    sorts: [{ property: "TimeStart", direction: "ascending" }],
  });

  return res.results.map(p => ({
    id: p.id,
    title: p.properties.Title?.title?.[0]?.plain_text || "",
    date: p.properties.Date?.date?.start || null,
    timeStart: p.properties.TimeStart?.rich_text?.[0]?.plain_text || null,
    timeEnd: p.properties.TimeEnd?.rich_text?.[0]?.plain_text || null,
    category: p.properties.Category?.select?.name || "Work",
    done: p.properties.Done?.checkbox || false,
  }));
}

async function queryGoals(data) {
  const n = getNotion("NOTION_GOALS_DATABASE_ID");
  if (!n) return [];

  const column = data.range || "today";
  const res = await n.client.databases.query({
    database_id: n.dbId,
    filter: {
      and: [
        { property: "Column", select: { equals: column } },
        { property: "Archived", checkbox: { equals: false } },
      ],
    },
    sorts: [{ timestamp: "created_time", direction: "ascending" }],
  });

  return res.results.map(p => ({
    id: p.id,
    text: p.properties.Name?.title?.[0]?.plain_text || "",
    column: p.properties.Column?.select?.name || "today",
    done: p.properties.Done?.checkbox || false,
  }));
}

// ── 覆盖更新 ────────────────────────────────────────────────────────────────────

async function handleUpdate(data, today) {
  const searchDate = data.search_date || today;
  const keyword = data.search_keyword || "";

  // 先在日程中搜索
  const schedules = await querySchedule({ date: searchDate });
  // 再在目标中搜索
  const goals = await queryGoals({ range: "today" });

  const allCandidates = [
    ...schedules.map(s => ({ ...s, db: "schedule" })),
    ...goals.map(g => ({ ...g, title: g.text, db: "goal" })),
  ];

  if (allCandidates.length === 0) {
    return { action_taken: "更新", reply: `没有找到 ${searchDate} 的相关条目，要新建一个吗？` };
  }

  // 用关键词简单匹配
  let matches = allCandidates;
  if (keyword) {
    matches = allCandidates.filter(c => c.title.includes(keyword));
    if (matches.length === 0) matches = allCandidates; // fallback 到全部
  }

  if (matches.length === 1) {
    // 单匹配：直接修改
    const target = matches[0];
    const changes = data.changes || {};
    return await applyUpdate(target, changes);
  }

  // 多匹配时，用 LLM 语义匹配
  if (keyword && matches.length > 1) {
    const llmMatch = await semanticMatch(keyword, matches);
    if (llmMatch) {
      const changes = data.changes || {};
      return await applyUpdate(llmMatch, changes);
    }
  }

  // 列出候选让用户选择
  const list = matches.map((c, i) => {
    const time = c.timeStart ? ` ${c.timeStart}` : "";
    return `${i + 1}) ${c.title}${time}`;
  }).join("\n");
  return { action_taken: "更新-待选择", reply: `找到 ${matches.length} 个匹配：\n${list}\n请告诉我改哪个？` };
}

async function semanticMatch(keyword, candidates) {
  const titles = candidates.map((c, i) => `${i + 1}. ${c.title}`).join("\n");
  const result = await callLLM({
    system: `从以下列表中选出最匹配"${keyword}"的一项，只返回序号数字。如果没有匹配，返回 0。`,
    user: titles,
    maxTokens: 10,
    temperature: 0,
  });
  if (!result.ok) return null;
  const idx = parseInt(result.raw, 10);
  if (idx > 0 && idx <= candidates.length) return candidates[idx - 1];
  return null;
}

async function applyUpdate(target, changes) {
  const n = target.db === "schedule"
    ? getNotion("NOTION_SCHEDULE_DATABASE_ID")
    : getNotion("NOTION_GOALS_DATABASE_ID");
  if (!n) throw new Error("Notion DB 未配置");

  const props = {};
  if (target.db === "schedule") {
    if (changes.date) props.Date = { date: { start: changes.date } };
    if (changes.timeStart) props.TimeStart = { rich_text: [{ text: { content: changes.timeStart } }] };
    if (changes.timeEnd) props.TimeEnd = { rich_text: [{ text: { content: changes.timeEnd } }] };
    if (changes.title) props.Title = { title: [{ text: { content: changes.title } }] };
    if (changes.category) props.Category = { select: { name: changes.category } };
  } else {
    if (changes.text) props.Name = { title: [{ text: { content: changes.text } }] };
    if (changes.column) props.Column = { select: { name: changes.column } };
  }

  if (Object.keys(props).length === 0) {
    return { action_taken: "更新", reply: `找到「${target.title}」，但没有需要修改的字段。请说明要改什么？` };
  }

  await n.client.pages.update({ page_id: target.id, properties: props });

  const changeDesc = Object.entries(changes).map(([k, v]) => `${k}→${v}`).join("，");
  return { action_taken: "更新", reply: `已更新「${target.title}」：${changeDesc}` };
}

// ── 删除 ────────────────────────────────────────────────────────────────────────

async function handleDelete(data, today) {
  const searchDate = data.search_date || today;
  const keyword = data.search_keyword || "";

  const schedules = await querySchedule({ date: searchDate });
  let matches = schedules;
  if (keyword) {
    matches = schedules.filter(s => s.title.includes(keyword));
    if (matches.length === 0) matches = schedules;
  }

  if (matches.length === 0) {
    return { action_taken: "删除", reply: `没有找到 ${searchDate} 的相关日程。` };
  }

  if (matches.length === 1) {
    return await archivePage(matches[0]);
  }

  if (keyword && matches.length > 1) {
    const llmMatch = await semanticMatch(keyword, matches);
    if (llmMatch) return await archivePage(llmMatch);
  }

  const list = matches.map((c, i) => `${i + 1}) ${c.title}`).join("\n");
  return { action_taken: "删除-待选择", reply: `找到 ${matches.length} 个匹配：\n${list}\n要取消哪个？` };
}

async function archivePage(target) {
  const n = getNotion("NOTION_SCHEDULE_DATABASE_ID");
  if (!n) throw new Error("Notion Schedule DB 未配置");

  await n.client.pages.update({
    page_id: target.id,
    archived: true,
  });

  const time = target.timeStart ? ` ${target.timeStart}` : "";
  return { action_taken: "删除", reply: `已取消「${target.title}」(${target.date}${time})，如需恢复可在 Notion 中找回。` };
}

// ── 纠正（跨 DB 移动）────────────────────────────────────────────────────────

async function handleCorrection(data, chatId) {
  const memory = await getMemory(chatId);
  if (memory.length === 0) {
    return { action_taken: "纠正", reply: "没有找到上一条操作记录，请直接告诉我要做什么。" };
  }

  if (data.correction_type === "reclassify") {
    return await reclassifyLast(data, chatId);
  }

  // modify 类型：简单回复，让用户明确说要改什么
  return { action_taken: "纠正", reply: "明白了，请告诉我正确的信息，我来修改。" };
}

async function reclassifyLast(data, chatId) {
  const memory = await getMemory(chatId);
  // 从 memory 中找 page_id 和 type 标记
  const lastAssistant = [...memory].reverse().find(m =>
    m.role === "assistant" && m.content.includes("[page_id:")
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
    // Schedule → Goal: 读取原日程 → 创建目标 → archive 原日程（失败则回滚）
    return await moveScheduleToGoal(oldPageId);
  } else if (oldType === "goal") {
    // Goal → Schedule: 读取原目标 → 创建日程 → archive 原目标（失败则回滚）
    return await moveGoalToSchedule(oldPageId);
  }

  return { action_taken: "纠正", reply: "上一条操作类型无法识别，请直接告诉我要做什么。" };
}

// Schedule → Goal（跨 DB 移动 + 回滚）
async function moveScheduleToGoal(pageId) {
  const nSched = getNotion("NOTION_SCHEDULE_DATABASE_ID");
  const nGoals = getNotion("NOTION_GOALS_DATABASE_ID");
  if (!nSched || !nGoals) throw new Error("Notion DB 未配置");

  // 1. 读取原日程
  const page = await nSched.client.pages.retrieve({ page_id: pageId });
  const p = page.properties;
  const title = p.Title?.title?.[0]?.plain_text || "";
  const date = p.Date?.date?.start || shanghaiToday();
  const notes = p.Notes?.rich_text?.[0]?.plain_text || "";

  // 2. 日期 → column 映射
  const today = shanghaiToday();
  const diffDays = Math.round((new Date(date) - new Date(today)) / 86400000);
  let column = "today";
  if (diffDays <= 0) column = "today";
  else if (diffDays === 1) column = "tomorrow";
  else if (diffDays <= 7) column = "this_week";
  else if (diffDays <= 14) column = "next_week";
  else if (diffDays <= 30) column = "this_month";
  else column = "this_year";

  // 3. 创建目标
  let newPageId;
  try {
    const newPage = await nGoals.client.pages.create({
      parent: { database_id: nGoals.dbId },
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

  // 4. Archive 原日程（失败则回滚：删除新创建的目标）
  try {
    await nSched.client.pages.update({ page_id: pageId, archived: true });
  } catch (err) {
    console.error("[correction] archive 失败，回滚新目标:", err.message);
    try {
      await nGoals.client.pages.update({ page_id: newPageId, archived: true });
    } catch (rollbackErr) {
      console.error("[correction] 回滚也失败:", rollbackErr.message);
    }
    return { action_taken: "纠正", reply: `纠正失败（归档原日程出错，已回滚）：${err.message}` };
  }

  const COLUMN_LABELS = { today: "今日", tomorrow: "明日", this_week: "本周", next_week: "下周", this_month: "本月", this_year: "今年" };
  return { action_taken: "纠正", pageId: newPageId, reply: `已纠正：「${title}」从日程移入${COLUMN_LABELS[column] || ""}目标` };
}

// Goal → Schedule（跨 DB 移动 + 回滚）
async function moveGoalToSchedule(pageId) {
  const nGoals = getNotion("NOTION_GOALS_DATABASE_ID");
  const nSched = getNotion("NOTION_SCHEDULE_DATABASE_ID");
  if (!nGoals || !nSched) throw new Error("Notion DB 未配置");

  // 1. 读取原目标
  const page = await nGoals.client.pages.retrieve({ page_id: pageId });
  const p = page.properties;
  const title = p.Name?.title?.[0]?.plain_text || "";
  const column = p.Column?.select?.name || "today";
  const notes = p.Note?.rich_text?.[0]?.plain_text || "";

  // 2. column → date 映射
  const today = shanghaiToday();
  const todayDate = new Date(today + "T12:00:00+08:00");
  let date = today;
  if (column === "tomorrow") {
    const d = new Date(todayDate); d.setDate(d.getDate() + 1);
    date = d.toISOString().slice(0, 10);
  } else if (column === "this_week") {
    const d = new Date(todayDate); d.setDate(d.getDate() + (5 - d.getDay() + 7) % 7 || 7);
    date = d.toISOString().slice(0, 10);
  }

  // 3. 创建日程
  let newPageId;
  try {
    const newPage = await nSched.client.pages.create({
      parent: { database_id: nSched.dbId },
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

  // 4. Archive 原目标（失败则回滚）
  try {
    await nGoals.client.pages.update({
      page_id: pageId,
      properties: {
        Archived: { checkbox: true },
        ArchivedAt: { date: { start: shanghaiToday() } },
      },
    });
  } catch (err) {
    console.error("[correction] archive 失败，回滚新日程:", err.message);
    try {
      await nSched.client.pages.update({ page_id: newPageId, archived: true });
    } catch (rollbackErr) {
      console.error("[correction] 回滚也失败:", rollbackErr.message);
    }
    return { action_taken: "纠正", reply: `纠正失败（归档原目标出错，已回滚）：${err.message}` };
  }

  return { action_taken: "纠正", pageId: newPageId, reply: `已纠正：「${title}」从目标移入日程（${date} 09:00）` };
}

// ── 生成回复文案 ────────────────────────────────────────────────────────────────

function buildReply(type, data, extra) {
  const COLUMN_LABELS = {
    today: "今日", tomorrow: "明日", this_week: "本周", next_week: "下周",
    this_month: "本月", next_month: "下月", this_year: "今年", lifetime: "终身",
  };

  const remaining = data.remaining_items?.length;
  const remainingHint = remaining ? `\n📋 还有 ${remaining} 项待安排，请逐一告诉我。` : "";

  switch (type) {
    case "schedule": {
      const time = data.timeStart ? ` ${data.timeStart}` : "";
      return `遵命，已安排：${data.date}${time} ${data.title}${remainingHint}`;
    }
    case "goal":
      return `收到，已加入${COLUMN_LABELS[data.column] || ""}目标：${data.text}${remainingHint}`;
    case "query": {
      if (extra?.schedules) {
        if (extra.schedules.length === 0) return "这天暂无日程安排。";
        const lines = extra.schedules.map(s => {
          const t = s.timeStart ? `${s.timeStart}${s.timeEnd ? "–" + s.timeEnd : ""}` : "全天";
          const icon = s.done ? "✅" : "📌";
          return `${icon} ${t} ${s.title}`;
        });
        return `${data.date || "今天"}的安排：\n${lines.join("\n")}`;
      }
      if (extra?.goals) {
        if (extra.goals.length === 0) return "暂无目标。";
        const done = extra.goals.filter(g => g.done).length;
        const lines = extra.goals.map(g => `${g.done ? "✅" : "⬜"} ${g.text}`);
        return `目标（${done}/${extra.goals.length} 完成）：\n${lines.join("\n")}`;
      }
      return "查询完成。";
    }
    case "update":
      return extra?.reply || "已更新。";
    case "delete":
      return extra?.reply || "已处理删除请求。";
    case "correction":
      return extra?.reply || "已纠正。";
    case "unknown":
      return data.message || "抱歉，我没有理解你的意思。能再说一遍吗？";
    default:
      return "已处理。";
  }
}

// ── POST handler ────────────────────────────────────────────────────────────────

export async function POST(request) {
  if (!auth(request)) return unauthorized();

  let body;
  try { body = await request.json(); } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const { input, input_type = "text", context: reqContext, dry_run } = body;
  if (!input?.trim()) {
    return NextResponse.json({ error: "input 不能为空" }, { status: 400 });
  }

  const today = shanghaiToday();
  const chatId = reqContext?.chat_id || "default";
  const context = { ...reqContext, dry_run: dry_run === true };

  // 1. 读取对话记忆（只取最近 3 轮=6条，避免长对话噪音干扰分类）
  const fullMemory = await getMemory(chatId);
  const memory = fullMemory.slice(-6);

  // 2. LLM 分类（用户输入前加提示，让 LLM 聚焦在当前消息）
  const userMsg = memory.length > 0
    ? `[用户最新消息，请根据此消息分类] ${input.trim()}`
    : input.trim();
  const llmResult = await callLLM({
    system: buildSystemPrompt(today),
    user: userMsg,
    context: memory,
  });

  // LLM 失败时优雅降级为 unknown（而不是返回 500 错误）
  let classified;
  if (!llmResult.ok) {
    if (llmResult.error === "OPENAI_API_KEY 未配置") {
      return NextResponse.json({
        status: "error",
        reply_text: "OSBORN 服务未配置，请联系管理员。",
        error: llmResult.error,
      }, { status: 503 });
    }
    // 所有其他 LLM 失败（JSON 解析失败、超时、refusal 等）→ 降级为 unknown
    console.warn("[understand] LLM 失败，降级为 unknown:", llmResult.error);
    classified = {
      type: "unknown",
      data: {
        message: llmResult.error === "refusal"
          ? "OSBORN 暂时无法处理这个请求，请换个方式描述。"
          : "没有完全理解你的意思，能再说得具体一些吗？",
      },
    };
  } else {
    // 3. 规则引擎后处理
    classified = postProcess(llmResult.data, today);
  }
  const { type, data } = classified;

  // 4. 执行动作
  let actionResult = {};
  try {
    switch (type) {
      case "schedule": {
        const pageId = await createSchedule(data, context);
        actionResult = { pageId, action_taken: "创建日程" };
        break;
      }
      case "goal": {
        const pageId = await createGoal(data, context);
        actionResult = { pageId, action_taken: "创建目标" };
        break;
      }
      case "query": {
        if (data.query_type === "goal") {
          const goals = await queryGoals(data);
          actionResult = { action_taken: "查询目标", goals };
        } else {
          const schedules = await querySchedule(data);
          actionResult = { action_taken: "查询日程", schedules };
        }
        break;
      }
      case "update":
        actionResult = await handleUpdate(data, today);
        break;
      case "delete":
        actionResult = await handleDelete(data, today);
        break;
      case "correction":
        actionResult = await handleCorrection(data, chatId);
        break;
      case "unknown":
      default:
        actionResult = { action_taken: "无法识别" };
        break;
    }
  } catch (err) {
    console.error("[understand] 执行失败:", err.message);
    return NextResponse.json({
      status: "error",
      reply_text: `执行失败：${err.message}`,
      error: err.message,
    }, { status: 503 });
  }

  // 5. 生成回复
  const replyText = buildReply(type, data, actionResult);

  // 6. 保存对话记忆（附带 page_id 供纠正时使用）
  const memoryReply = actionResult.pageId
    ? `${replyText}\n[page_id:${actionResult.pageId}][type:${type}]`
    : replyText;
  await appendMemory(chatId, input.trim(), memoryReply);

  // 7. 返回结果
  return NextResponse.json({
    status: "success",
    action_taken: actionResult.action_taken,
    summary: replyText,
    reply_text: replyText,
    details: { type, ...data },
    ...(actionResult.pageId && { page_id: actionResult.pageId }),
    ...(actionResult.schedules && { schedules: actionResult.schedules }),
    ...(actionResult.goals && { goals: actionResult.goals }),
  });
}

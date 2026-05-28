const LOCATION_PATTERN = "广场|购物中心|商场|中心|酒店|咖啡厅|咖啡|餐厅|饭店|大厦|大楼|楼|路口|路|街道|街|公司|机场|车站|火车站|地铁站|学校|医院|公园|会议室|门店|店|馆|里|苑|坊|台";
const VALID_CATEGORIES = ["Work", "Event", "Family"];
const VALID_COLUMNS = ["inbox", "today", "tomorrow", "this_week", "next_week", "this_month", "next_month", "this_year", "lifetime"];

function enrichTitle(text) {
  if (!text) return text;

  let result = text.replace(
    /([和跟与约见陪请])([^\s@&，。！？,.!?0-9]{1,4}?)(碰面|开会|见面|吃饭|喝茶|喝咖啡|聊聊|聊|一起|会面|碰头|谈谈|谈)/g,
    (_, prefix, name, suffix) => `${prefix}&${name}${suffix}`
  );
  result = result.replace(
    new RegExp(`(^|[^@])([^\\s@&，。！？,.!?0-9]{1,8}?(?:${LOCATION_PATTERN}))`, "gm"),
    (_, before, location) => `${before}@${location}`
  );
  return result;
}

function addHour(timeStr, hours) {
  const [hour, minute] = timeStr.split(":").map(Number);
  const nextHour = Math.min(hour + hours, 23);
  return `${String(nextHour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function inferCategory(text) {
  if (/同事|客户|开会|会议|工作|汇报|项目|需求|上线|部署|review|对接|甲方/.test(text)) return "Work";
  if (/家人|孩子|父母|妈|爸|老婆|老公|女儿|儿子|正阳|家庭/.test(text)) return "Family";
  return "Event";
}

export function postProcessUnderstoodResult(result, today) {
  if (!result || !result.data) return result;

  if (result.type === "schedule") {
    const data = result.data;
    if (!data.date) data.date = today;
    if (data.timeStart && !data.timeEnd) {
      data.timeEnd = addHour(data.timeStart, 1);
    }
    if (!data.category || !VALID_CATEGORIES.includes(data.category)) {
      data.category = inferCategory(data.title || "");
    }
    if (data.title) data.title = enrichTitle(data.title);
    if (data.notes) data.notes = enrichTitle(data.notes);
  }

  if (result.type === "goal") {
    const data = result.data;
    if (!data.column || !VALID_COLUMNS.includes(data.column)) {
      data.column = "today";
    }
    if (data.text) data.text = enrichTitle(data.text);
  }

  return result;
}

export async function semanticMatchCandidates(keyword, candidates, deps = {}) {
  const callLLM = deps.callLLM;
  if (typeof callLLM !== "function") {
    throw new Error("semanticMatchCandidates requires callLLM");
  }

  const titles = candidates.map((candidate, index) => `${index + 1}. ${candidate.title}`).join("\n");
  const result = await callLLM({
    system: `从以下列表中选出最匹配"${keyword}"的一项，只返回序号数字。如果没有匹配，返回 0。`,
    user: titles,
    maxTokens: 10,
    temperature: 0,
  });
  if (!result.ok) return null;

  const idx = parseInt(result.raw, 10);
  if (idx > 0 && idx <= candidates.length) {
    return candidates[idx - 1];
  }
  return null;
}

export function buildUnderstandReply(type, data, extra) {
  const columnLabels = {
    today: "今日",
    tomorrow: "明日",
    this_week: "本周",
    next_week: "下周",
    this_month: "本月",
    next_month: "下月",
    this_year: "今年",
    lifetime: "终身",
  };

  const remaining = data.remaining_items?.length;
  const remainingHint = remaining ? `\n📋 还有 ${remaining} 项待安排，请逐一告诉我。` : "";

  switch (type) {
    case "schedule": {
      const time = data.timeStart ? ` ${data.timeStart}` : "";
      return `遵命，已安排：${data.date}${time} ${data.title}${remainingHint}`;
    }
    case "goal":
      return `收到，已加入${columnLabels[data.column] || ""}目标：${data.text}${remainingHint}`;
    case "query":
      if (extra?.schedules) {
        if (extra.schedules.length === 0) return "这天暂无日程安排。";
        return `${data.date || "今天"}的安排：\n${extra.schedules.map((schedule) => {
          const time = schedule.timeStart ? `${schedule.timeStart}${schedule.timeEnd ? `–${schedule.timeEnd}` : ""}` : "全天";
          const icon = schedule.done ? "✅" : "📌";
          return `${icon} ${time} ${schedule.title}`;
        }).join("\n")}`;
      }
      if (extra?.goals) {
        if (extra.goals.length === 0) return "暂无目标。";
        const done = extra.goals.filter((goal) => goal.done).length;
        return `目标（${done}/${extra.goals.length} 完成）：\n${extra.goals.map((goal) => `${goal.done ? "✅" : "⬜"} ${goal.text}`).join("\n")}`;
      }
      return "查询完成。";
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

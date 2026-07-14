import { DEFAULT_TIMEZONE, composeISO } from "../../../../lib/i18n/timezone.js";

const EVENT_LABELS = {
  "knowledge.captured": "保存了知识",
  "knowledge.read": "阅读了知识",
  "knowledge.unread": "将知识标回未读",
  "knowledge.archived": "归档了知识",
  "knowledge.unarchived": "恢复了知识",
  "knowledge.starred": "收藏了知识",
  "knowledge.unstarred": "取消收藏知识",
  "knowledge.actionized": "把知识转化为行动",
  "goal.completed": "完成了目标",
};

export function shanghaiDayBounds(date, tz = DEFAULT_TIMEZONE) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "")) throw new Error("invalid_date");
  const fromDate = new Date(composeISO(date, "00:00", tz));
  if (Number.isNaN(fromDate.getTime())) throw new Error("invalid_date");
  const toDate = new Date(fromDate.getTime() + 86_400_000);
  return { from: fromDate.toISOString(), to: toDate.toISOString() };
}

export async function listTimelineDay(date, { repo, userId, tz = DEFAULT_TIMEZONE }) {
  const bounds = shanghaiDayBounds(date, tz);
  const events = await repo.listRange({ userId, ...bounds });
  return {
    date,
    timezone: tz,
    events: [...events].sort((a, b) => Date.parse(a.occurred_at) - Date.parse(b.occurred_at)),
  };
}

export function buildJournalNarrative(date, events = [], reviewSessions = []) {
  const lines = events.map((event) => EVENT_LABELS[event.event_type] || event.event_type);
  const counts = new Map();
  for (const label of lines) counts.set(label, (counts.get(label) || 0) + 1);
  const facts = [...counts].map(([label, count]) => `${label}${count > 1 ? ` ${count} 次` : ""}`);
  const decisions = reviewSessions.reduce((sum, session) => sum + (session.decisions_count || 0), 0);
  if (facts.length === 0 && decisions === 0) return `${date} 暂无已记录的活动。`;
  const activityText = facts.length ? `今天${facts.join("，")}。` : "";
  const reviewText = decisions ? `复盘中完成了 ${decisions} 个判断。` : "";
  return `${date}。${activityText}${reviewText}`;
}

export async function generateJournalEntry({ date, userId, narrative }, deps) {
  const existing = await deps.journalRepo.getByDate({ userId, date });
  if (typeof narrative === "string") {
    const edited = narrative.trim();
    if (!edited) throw new Error("narrative_required");
    return deps.journalRepo.upsert({
      userId, date, narrative: edited,
      sourceEventIds: existing?.source_event_ids || [], edited: true,
    });
  }

  const timeline = await listTimelineDay(date, { repo: deps.activityRepo, userId });
  const sessions = await deps.reviewSessionRepo.listDay({ userId, ...shanghaiDayBounds(date) });
  const draft = buildJournalNarrative(date, timeline.events, sessions);
  let finalNarrative = draft;
  if (deps.refine) {
    try { finalNarrative = (await deps.refine(draft)).trim() || draft; } catch { finalNarrative = draft; }
  }
  return deps.journalRepo.upsert({
    userId,
    date,
    narrative: finalNarrative,
    sourceEventIds: timeline.events.map((event) => event.id).filter((id) => id != null),
    edited: false,
  });
}

export { EVENT_LABELS };

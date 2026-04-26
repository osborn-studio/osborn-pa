const GOAL_CALENDAR_LINK_RE = /<!--\s*osborn:goal-calendar-link\s+({[^]*?})\s*-->/;
const GOAL_ID_RE = /"goal_id"\s*:\s*"([^"]+)"/;

export function extractGoalDueDate(goal = {}) {
  if (goal.dueDate) return goal.dueDate;

  const note = typeof goal.note === "string" ? goal.note : "";
  const match = note.match(GOAL_CALENDAR_LINK_RE);
  if (!match) return null;

  try {
    const metadata = JSON.parse(match[1]);
    return typeof metadata.dueDate === "string" && metadata.dueDate.trim()
      ? metadata.dueDate.trim()
      : null;
  } catch {
    return null;
  }
}

export function formatGoalDueDate(date) {
  if (!date || typeof date !== "string") return null;
  const parts = date.split("-");
  if (parts.length !== 3) return date;
  const [, month, day] = parts;
  return `${Number(month)}/${Number(day)}`;
}

export function upsertGoalDueDateNote(note = "", dueDate) {
  const cleanNote = typeof note === "string" ? note : "";
  const metadata = `<!-- osborn:goal-calendar-link ${JSON.stringify({ dueDate })} -->`;

  if (GOAL_CALENDAR_LINK_RE.test(cleanNote)) {
    return cleanNote.replace(GOAL_CALENDAR_LINK_RE, metadata);
  }

  return cleanNote ? `${cleanNote.trimEnd()}\n${metadata}` : metadata;
}

export function extractLinkedGoalIdFromScheduleEvent(event = {}) {
  const notes = typeof event.notes === "string" ? event.notes : "";
  const match = notes.match(GOAL_ID_RE);
  return match?.[1] || null;
}

export function collectGoalDueDatesFromEvents(events = []) {
  const dueDates = {};

  for (const event of events) {
    const goalId = extractLinkedGoalIdFromScheduleEvent(event);
    if (!goalId || !event.date) continue;

    if (!dueDates[goalId] || event.date < dueDates[goalId]) {
      dueDates[goalId] = event.date;
    }
  }

  return dueDates;
}

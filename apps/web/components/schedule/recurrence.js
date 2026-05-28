export const RECURRENCE_LIMIT = 120;
export const RECURRENCE_NEVER_DAYS = 365;
export const RECURRENCE_NOTE_MARKER = "osborn:schedule-recurrence";
export const DELETE_SCOPES = {
  one: "one",
  following: "following",
  all: "all",
};

export function addDaysIso(dateIso, days) {
  if (!dateIso) return "";
  const d = new Date(`${dateIso}T00:00:00+08:00`);
  if (Number.isNaN(d.getTime())) return "";
  d.setDate(d.getDate() + days);
  return d.toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
}

export function defaultRecurrenceUntil(dateIso) {
  return addDaysIso(dateIso, 28);
}

export function defaultNeverRecurrenceUntil(dateIso) {
  return addDaysIso(dateIso, RECURRENCE_NEVER_DAYS);
}

export function createRecurrenceId() {
  return `rec-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function expandRecurringEvents(fields) {
  const recurrence = fields?.recurrence || {};
  const frequency = recurrence.frequency || "none";
  const base = stripRecurrence(fields);
  if (frequency === "none") return [base];
  if (!base.date) return [base];

  const stepDays = frequency === "weekly" ? 7 : 1;
  const endMode = recurrence.endMode === "never" ? "never" : "date";
  const until = endMode === "never"
    ? defaultNeverRecurrenceUntil(base.date)
    : recurrence.until;
  if (!until) return [base];

  const recurrenceId = recurrence.id || createRecurrenceId();
  const meta = {
    id: recurrenceId,
    frequency,
    endMode,
    startDate: base.date,
    endDate: endMode === "date" ? until : null,
    generatedUntil: until,
    title: base.title || "",
    timeStart: base.timeStart || null,
    timeEnd: base.timeEnd || null,
    category: base.category || "Work",
  };
  const events = [];
  for (let date = base.date; date && date <= until && events.length < RECURRENCE_LIMIT; date = addDaysIso(date, stepDays)) {
    events.push({
      ...base,
      date,
      notes: upsertScheduleRecurrenceNote(base.notes || "", {
        ...meta,
        occurrenceDate: date,
      }),
    });
  }
  return events.length > 0 ? events : [base];
}

function stripRecurrence(fields) {
  const { recurrence, ...eventFields } = fields || {};
  return eventFields;
}

function markerRegex() {
  return new RegExp(`\\n?<!--\\s*${RECURRENCE_NOTE_MARKER}\\s+({[\\s\\S]*?})\\s*-->\\n?`, "m");
}

export function parseScheduleRecurrenceNote(notes = "") {
  const match = String(notes || "").match(markerRegex());
  if (!match) return null;
  try {
    const raw = JSON.parse(match[1]);
    return raw?.id ? raw : null;
  } catch {
    return null;
  }
}

export function stripScheduleRecurrenceNote(notes = "") {
  return String(notes || "").replace(markerRegex(), "").trim();
}

export function upsertScheduleRecurrenceNote(notes = "", recurrence = {}) {
  const body = stripScheduleRecurrenceNote(notes);
  const marker = `<!-- ${RECURRENCE_NOTE_MARKER} ${JSON.stringify(recurrence)} -->`;
  return body ? `${body}\n\n${marker}` : marker;
}

export function recurrenceFallbackKey(event = {}) {
  return [
    event.title || "",
    event.timeStart || "",
    event.timeEnd || "",
    event.category || "Work",
  ].join("|").toLowerCase();
}

export function sameRecurrenceGroup(a = {}, b = {}) {
  const aMeta = parseScheduleRecurrenceNote(a.notes);
  const bMeta = parseScheduleRecurrenceNote(b.notes);
  if (aMeta?.id && bMeta?.id) return aMeta.id === bMeta.id;
  return recurrenceFallbackKey(a) === recurrenceFallbackKey(b);
}

export function isRecurringEvent(event = {}) {
  return !!parseScheduleRecurrenceNote(event.notes);
}

export function hasRecurrenceDeleteOptions(events = [], target = {}) {
  if (isRecurringEvent(target)) return true;
  return events.filter(event => sameRecurrenceGroup(event, target)).length > 1;
}

export function deleteScopeLabel(scope) {
  if (scope === DELETE_SCOPES.following) return "此日程及后续";
  if (scope === DELETE_SCOPES.all) return "整个重复系列";
  return "仅此日程";
}

export function selectEventsForRecurrenceDelete(events = [], target = {}, scope = DELETE_SCOPES.one) {
  if (scope === DELETE_SCOPES.one) return target?.id ? [target] : [];
  return events
    .filter(event => sameRecurrenceGroup(event, target))
    .filter(event => scope === DELETE_SCOPES.all || String(event.date || "") >= String(target.date || ""))
    .sort((a, b) => String(a.date || "").localeCompare(String(b.date || "")));
}

export function recurrenceDeleteFetchRange(target = {}, scope = DELETE_SCOPES.one) {
  if (scope === DELETE_SCOPES.one || !target.date) return null;
  const meta = parseScheduleRecurrenceNote(target.notes);
  const start = scope === DELETE_SCOPES.all
    ? (meta?.startDate || addDaysIso(target.date, -RECURRENCE_NEVER_DAYS))
    : target.date;
  const end = meta?.generatedUntil || meta?.endDate || addDaysIso(target.date, RECURRENCE_NEVER_DAYS);
  return { from: start, to: end };
}

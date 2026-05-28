export const RECURRENCE_LIMIT = 120;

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

export function expandRecurringEvents(fields) {
  const recurrence = fields?.recurrence || {};
  const frequency = recurrence.frequency || "none";
  const base = stripRecurrence(fields);
  if (frequency === "none") return [base];
  if (!base.date || !recurrence.until) return [base];

  const stepDays = frequency === "weekly" ? 7 : 1;
  const events = [];
  for (let date = base.date; date && date <= recurrence.until && events.length < RECURRENCE_LIMIT; date = addDaysIso(date, stepDays)) {
    events.push({ ...base, date });
  }
  return events.length > 0 ? events : [base];
}

function stripRecurrence(fields) {
  const { recurrence, ...eventFields } = fields || {};
  return eventFields;
}

import { describe, expect, it } from "vitest";
import {
  DELETE_SCOPES,
  RECURRENCE_LIMIT,
  addDaysIso,
  defaultNeverRecurrenceUntil,
  defaultRecurrenceUntil,
  expandRecurringEvents,
  parseScheduleRecurrenceNote,
  recurrenceDeleteFetchRange,
  selectEventsForRecurrenceDelete,
} from "../components/schedule/recurrence.js";

describe("schedule recurrence expansion", () => {
  it("keeps one-off events unchanged and strips recurrence metadata", () => {
    const expanded = expandRecurringEvents({
      title: "One-off",
      date: "2026-05-28",
      timeStart: "09:00",
      timeEnd: "10:00",
      recurrence: { frequency: "none", until: "2026-06-28" },
    });

    expect(expanded).toEqual([
      { title: "One-off", date: "2026-05-28", timeStart: "09:00", timeEnd: "10:00" },
    ]);
  });

  it("expands daily events through the inclusive end date", () => {
    const expanded = expandRecurringEvents({
      title: "Daily standup",
      date: "2026-05-28",
      timeStart: "09:00",
      timeEnd: "09:30",
      recurrence: { frequency: "daily", until: "2026-05-31" },
    });

    expect(expanded.map(event => event.date)).toEqual([
      "2026-05-28",
      "2026-05-29",
      "2026-05-30",
      "2026-05-31",
    ]);
  });

  it("expands weekly events on the same weekday", () => {
    const expanded = expandRecurringEvents({
      title: "Weekly review",
      date: "2026-05-28",
      timeStart: "14:00",
      timeEnd: "15:00",
      recurrence: { frequency: "weekly", until: "2026-06-18" },
    });

    expect(expanded.map(event => event.date)).toEqual([
      "2026-05-28",
      "2026-06-04",
      "2026-06-11",
      "2026-06-18",
    ]);
  });

  it("caps accidental long recurrences", () => {
    const expanded = expandRecurringEvents({
      title: "Long habit",
      date: "2026-01-01",
      recurrence: { frequency: "daily", until: "2027-01-01" },
    });

    expect(expanded).toHaveLength(RECURRENCE_LIMIT);
  });

  it("supports never-ending recurrences by generating a bounded one-year window", () => {
    const expanded = expandRecurringEvents({
      title: "Daily habit",
      date: "2026-05-28",
      recurrence: { frequency: "daily", endMode: "never" },
    });

    expect(expanded).toHaveLength(RECURRENCE_LIMIT);
    expect(parseScheduleRecurrenceNote(expanded[0].notes)).toMatchObject({
      frequency: "daily",
      endMode: "never",
      startDate: "2026-05-28",
      generatedUntil: defaultNeverRecurrenceUntil("2026-05-28"),
    });
  });

  it("selects recurring delete scopes like Google Calendar", () => {
    const expanded = expandRecurringEvents({
      title: "Weekly review",
      date: "2026-05-28",
      timeStart: "09:00",
      timeEnd: "10:00",
      category: "Work",
      recurrence: { frequency: "weekly", until: "2026-06-18" },
    }).map((event, index) => ({ ...event, id: `e${index}` }));

    expect(selectEventsForRecurrenceDelete(expanded, expanded[1], DELETE_SCOPES.one).map(e => e.id)).toEqual(["e1"]);
    expect(selectEventsForRecurrenceDelete(expanded, expanded[1], DELETE_SCOPES.following).map(e => e.id)).toEqual(["e1", "e2", "e3"]);
    expect(selectEventsForRecurrenceDelete(expanded, expanded[1], DELETE_SCOPES.all).map(e => e.id)).toEqual(["e0", "e1", "e2", "e3"]);
    expect(recurrenceDeleteFetchRange(expanded[1], DELETE_SCOPES.all)).toEqual({
      from: "2026-05-28",
      to: "2026-06-18",
    });
  });

  it("defaults recurrence end to four weeks after start", () => {
    expect(defaultRecurrenceUntil("2026-05-28")).toBe("2026-06-25");
    expect(defaultNeverRecurrenceUntil("2026-05-28")).toBe("2027-05-28");
    expect(addDaysIso("2026-05-28", 7)).toBe("2026-06-04");
  });
});

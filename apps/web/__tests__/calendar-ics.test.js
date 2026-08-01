// __tests__/calendar-ics.test.js
// 测试 iCalendar 格式生成逻辑

import { describe, it, expect } from "vitest";

// ── 被测工具函数（从 route.js 提取）─────────────────────────────────────────
function icsEscape(str) {
  return String(str || "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");
}

function icsDateTime(date, time) {
  if (!date) return null;
  if (!time) return `${date.replace(/-/g, "")}`;
  const [h, m] = time.split(":").map(s => s.padStart(2, "0"));
  return `${date.replace(/-/g, "")}T${h}${m}00`;
}

const ICS_UID_DOMAIN = "humaner.me";

function buildVEvent(event) {
  const uid = `${event.id}@${ICS_UID_DOMAIN}`;
  const dtstart = icsDateTime(event.date, event.timeStart);
  const now = "20260322T080000Z";
  const lines = ["BEGIN:VEVENT", `UID:${uid}`, `DTSTAMP:${now}`];
  if (event.timeStart) {
    lines.push(`DTSTART;TZID=Asia/Shanghai:${dtstart}`);
    const dtend = icsDateTime(event.date, event.timeEnd || event.timeStart);
    lines.push(`DTEND;TZID=Asia/Shanghai:${dtend}`);
  } else {
    lines.push(`DTSTART;VALUE=DATE:${dtstart}`);
    lines.push(`DTEND;VALUE=DATE:${dtstart}`);
  }
  lines.push(`SUMMARY:${icsEscape(event.title)}`);
  if (event.category) lines.push(`CATEGORIES:${icsEscape(event.category)}`);
  if (event.done) lines.push("STATUS:COMPLETED");
  lines.push("END:VEVENT");
  return lines.join("\r\n");
}

// ── 测试 ─────────────────────────────────────────────────────────────────────
describe("icsDateTime", () => {
  it("有时间的日程格式正确", () => {
    expect(icsDateTime("2026-03-22", "09:00")).toBe("20260322T090000");
  });
  it("全天日程格式正确", () => {
    expect(icsDateTime("2026-03-22", null)).toBe("20260322");
  });
  it("无日期返回 null", () => {
    expect(icsDateTime(null, "09:00")).toBeNull();
  });
});

describe("icsEscape", () => {
  it("转义分号", () => {
    expect(icsEscape("A;B")).toBe("A\\;B");
  });
  it("转义逗号", () => {
    expect(icsEscape("A,B")).toBe("A\\,B");
  });
  it("转义换行", () => {
    expect(icsEscape("A\nB")).toBe("A\\nB");
  });
  it("转义反斜杠", () => {
    expect(icsEscape("A\\B")).toBe("A\\\\B");
  });
});

describe("buildVEvent", () => {
  it("包含 BEGIN:VEVENT 和 END:VEVENT", () => {
    const v = buildVEvent({ id: "abc", title: "测试日程", date: "2026-03-22", timeStart: "10:00", timeEnd: "11:00", category: "Work", done: false });
    expect(v).toContain("BEGIN:VEVENT");
    expect(v).toContain("END:VEVENT");
  });

  it("UID 保留历史域名以避免订阅迁移后重复事件", () => {
    const v = buildVEvent({ id: "xyz", title: "T", date: "2026-03-22", timeStart: null, category: "Event", done: false });
    expect(v).toContain("UID:xyz@humaner.me");
  });

  it("有时间的日程使用 DTSTART;TZID=Asia/Shanghai", () => {
    const v = buildVEvent({ id: "1", title: "会议", date: "2026-03-22", timeStart: "14:00", timeEnd: "15:00", category: "Work", done: false });
    expect(v).toContain("DTSTART;TZID=Asia/Shanghai:20260322T140000");
  });

  it("全天日程使用 DTSTART;VALUE=DATE", () => {
    const v = buildVEvent({ id: "2", title: "全天事件", date: "2026-03-22", timeStart: null, category: "Event", done: false });
    expect(v).toContain("DTSTART;VALUE=DATE:20260322");
  });

  it("已完成日程包含 STATUS:COMPLETED", () => {
    const v = buildVEvent({ id: "3", title: "Done", date: "2026-03-22", timeStart: "09:00", category: "Work", done: true });
    expect(v).toContain("STATUS:COMPLETED");
  });

  it("特殊字符被正确转义", () => {
    const v = buildVEvent({ id: "4", title: "测试;逗号,分号", date: "2026-03-22", timeStart: "09:00", category: "Work", done: false });
    expect(v).toContain("SUMMARY:测试\\;逗号\\,分号");
  });
});

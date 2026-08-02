import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const tide = readFileSync(new URL("../components/TideCalendar.jsx", import.meta.url), "utf8");
const grid = readFileSync(new URL("../components/WeekGridView.jsx", import.meta.url), "utf8");
const month = readFileSync(new URL("../components/MonthCalendarView.jsx", import.meta.url), "utf8");
const tasks = readFileSync(new URL("../components/TaskPanel.jsx", import.meta.url), "utf8");
const header = readFileSync(new URL("../components/AppHeaderNav.jsx", import.meta.url), "utf8");
const voice = readFileSync(new URL("../components/VoiceCommandFAB.jsx", import.meta.url), "utf8");

describe("Calendar Skill closeout views", () => {
  it("offers day, three-day, week, and month modes", () => {
    expect(tide).toContain('["day", "日"]');
    expect(tide).toContain('["3day", "3日"]');
    expect(tide).toContain('["week", "周"]');
    expect(tide).toContain('["month", "月"]');
    expect(tide).toContain("<MonthCalendarView");
  });

  it("reuses the full-day grid for one, three, and seven days", () => {
    expect(grid).toContain("dayCount = 7");
    expect(grid).toContain("visiblePeriodDays");
    expect(grid).toContain("HOUR_START  = 0");
    expect(grid).toContain('"resize-top"');
    expect(grid).toContain('"resize-bottom"');
  });

  it("opens a month cell in the editable day timeline", () => {
    expect(month).toContain("onOpenDay?.(date)");
    expect(tide).toContain('setCalendarRange("day")');
  });

  it("mounts an owner-scoped task panel on Calendar Skill", () => {
    expect(tide).toContain("isCalendarSurface && <TaskPanel />");
    expect(tasks).toContain('fetch("/api/life/tasks")');
    expect(tasks).toContain('method: "PATCH"');
  });

  it("records goal achievement, archive, and restore in the daily review journey", () => {
    expect(tide).toContain("recordGoalReview");
    expect(tide).toContain('goal?.done ? "achieved" : "archived"');
    expect(tide).toContain('recordGoalReview(goal, "restored")');
  });

  it("keeps the icon navigation inside narrow mobile headers", () => {
    expect(header).toContain('className="app-header-nav"');
    expect(header).toContain('minWidth: 0');
    expect(header).toContain('overflowX: "auto"');
  });

  it("keeps the voice button server and hydration layouts deterministic", () => {
    expect(voice).toContain("const [isMobile, setIsMobile] = useState(false)");
    expect(voice).toContain("window.matchMedia('(max-width: 600px)')");
    expect(voice).not.toContain("window.innerWidth <= 600");
  });
});

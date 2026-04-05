import { createScheduleItem, listScheduleItems, updateScheduleItem } from "../app/api/lib/services/schedule.js";

function makeRepo() {
  return {
    listByDate: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  };
}

describe("schedule service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("lists schedule items through repository", async () => {
    const repo = makeRepo();
    repo.listByDate.mockResolvedValueOnce([{ id: "s1", title: "Standup" }]);

    const result = await listScheduleItems({ date: "2026-04-04" }, { repo });

    expect(result).toEqual([{ id: "s1", title: "Standup" }]);
    expect(repo.listByDate).toHaveBeenCalledWith({ date: "2026-04-04" });
  });

  it("maps canonical category into notion format on create", async () => {
    const repo = makeRepo();
    repo.create.mockResolvedValueOnce({ id: "s1", category: "Work" });

    const result = await createScheduleItem({
      title: "Standup",
      date: "2026-04-04",
      category: "work",
    }, { repo });

    expect(result).toEqual({ id: "s1", category: "Work" });
    expect(repo.create).toHaveBeenCalledWith({
      title: "Standup",
      date: "2026-04-04",
      timeStart: null,
      timeEnd: null,
      category: "Work",
      done: false,
      notes: "",
    });
  });

  it("maps patch category into notion format on update", async () => {
    const repo = makeRepo();
    repo.update.mockResolvedValueOnce({ id: "s1", category: "Family" });

    await updateScheduleItem("s1", { category: "family" }, { repo });

    expect(repo.update).toHaveBeenCalledWith("s1", { category: "Family" });
  });

  it("returns a validation response for empty patch payload", async () => {
    const repo = makeRepo();

    const result = await updateScheduleItem("s1", {}, { repo });

    expect(result).toEqual({ error: "没有可更新的字段", statusCode: 400 });
    expect(repo.update).not.toHaveBeenCalled();
  });
});

import { createGoal, listGoals, updateGoal } from "../app/api/lib/services/goals.js";

function makeRepo() {
  return {
    list: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  };
}

describe("goals service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("lists goals through repository", async () => {
    const repo = makeRepo();
    repo.list.mockResolvedValueOnce([{ id: "g1", text: "Ship refactor" }]);

    const result = await listGoals({ repo });

    expect(result).toEqual([{ id: "g1", text: "Ship refactor" }]);
    expect(repo.list).toHaveBeenCalledOnce();
  });

  it("retries create once after notion rate limit", async () => {
    const repo = makeRepo();
    repo.create
      .mockRejectedValueOnce({ status: 429 })
      .mockResolvedValueOnce({ id: "g1", text: "Ship refactor" });

    const result = await createGoal({ text: "Ship refactor", column: "today" }, { repo });

    expect(result).toEqual({ id: "g1", text: "Ship refactor" });
    expect(repo.create).toHaveBeenCalledTimes(2);
  });

  it("fills doneAt when marking a goal done", async () => {
    const repo = makeRepo();
    repo.update.mockResolvedValueOnce({ id: "g1", done: true, doneAt: "2026-04-04" });

    const result = await updateGoal("g1", { done: true }, { repo });

    expect(result.done).toBe(true);
    expect(repo.update).toHaveBeenCalledWith("g1", expect.objectContaining({
      done: true,
      doneAt: expect.any(String),
    }));
  });

  it("clears doneAt when marking a goal undone", async () => {
    const repo = makeRepo();
    repo.update.mockResolvedValueOnce({ id: "g1", done: false, doneAt: null });

    await updateGoal("g1", { done: false }, { repo });

    expect(repo.update).toHaveBeenCalledWith("g1", { done: false, doneAt: null });
  });

  it("returns a validation response for empty patch payload", async () => {
    const repo = makeRepo();

    const result = await updateGoal("g1", {}, { repo });

    expect(result).toEqual({ error: "没有可更新的字段", statusCode: 400 });
    expect(repo.update).not.toHaveBeenCalled();
  });
});

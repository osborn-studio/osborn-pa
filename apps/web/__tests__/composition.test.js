vi.mock("../lib/local/legacy-knowledge-consumer-policy.js", () => ({
  legacyKnowledgeConsumerState: vi.fn(() => ({ active: true, code: "LEGACY_KNOWLEDGE_ACTIVE" })),
}));

vi.mock("../app/api/lib/repositories/notion-goals.js", () => ({
  createNotionGoalRepository: vi.fn(),
}));

vi.mock("../app/api/lib/repositories/notion-schedule.js", () => ({
  createNotionScheduleRepository: vi.fn(),
}));

vi.mock("../app/api/lib/repositories/knowledge-supabase.js", () => ({
  createKnowledgeRepository: vi.fn(),
}));

vi.mock("../app/api/lib/knowledge/supabase.js", () => ({
  generateDigestOnSave: vi.fn(),
}));

vi.mock("../app/api/lib/services/inbox.js", () => ({
  processInboxGoal: vi.fn(),
  pullInboxItems: vi.fn(),
}));

import { createKnowledgeRepository } from "../app/api/lib/repositories/knowledge-supabase.js";
import { createNotionGoalRepository } from "../app/api/lib/repositories/notion-goals.js";
import { createNotionScheduleRepository } from "../app/api/lib/repositories/notion-schedule.js";
import { generateDigestOnSave } from "../app/api/lib/knowledge/supabase.js";
import { processInboxGoal, pullInboxItems } from "../app/api/lib/services/inbox.js";
import {
  createGoalService,
  createInboxService,
  createKnowledgeService,
  createLifeLinkService,
  createScheduleService,
} from "../app/api/lib/runtime/composition.js";

describe("runtime composition", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("wires goal repository into the goal service", async () => {
    const repo = {
      list: vi.fn().mockResolvedValue([{ id: "g1" }]),
      create: vi.fn(),
      update: vi.fn(),
      archive: vi.fn(),
    };
    createNotionGoalRepository.mockReturnValueOnce(repo);

    const service = createGoalService();
    const result = await service.list();

    expect(result).toEqual([{ id: "g1" }]);
    expect(repo.list).toHaveBeenCalledOnce();
  });

  it("wires schedule repository into the schedule service", async () => {
    const repo = {
      listByDate: vi.fn().mockResolvedValue([{ id: "s1" }]),
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
    };
    createNotionScheduleRepository.mockReturnValueOnce(repo);

    const service = createScheduleService();
    const result = await service.list({ date: "2026-04-04" });

    expect(result).toEqual([{ id: "s1" }]);
    expect(repo.listByDate).toHaveBeenCalledWith({ date: "2026-04-04" });
  });

  it("wires goal and schedule repositories into the life link service", async () => {
    const goalRepo = {
      list: vi.fn(),
      get: vi.fn().mockResolvedValue({ id: "g1", text: "Write launch notes" }),
      create: vi.fn(),
      update: vi.fn(),
      archive: vi.fn(),
    };
    const scheduleRepo = {
      listByDate: vi.fn(),
      create: vi.fn().mockResolvedValue({ id: "s1", title: "Write launch notes" }),
      update: vi.fn(),
      remove: vi.fn(),
    };
    createNotionGoalRepository.mockReturnValueOnce(goalRepo);
    createNotionScheduleRepository.mockReturnValueOnce(scheduleRepo);

    const service = createLifeLinkService();
    const result = await service.linkGoalToEvent({
      operation: "link_goal_to_event",
      goal_id: "g1",
      event: { date: "2026-04-27" },
      sync_completion: true,
    });

    expect(result.event_id).toBe("s1");
    expect(goalRepo.get).toHaveBeenCalledWith("g1");
    expect(scheduleRepo.create).toHaveBeenCalledWith(expect.objectContaining({
      title: "Write launch notes",
      date: "2026-04-27",
    }));
  });

  it("wires repository and digest generator into the knowledge service", async () => {
    const repo = {
      getByUrl: vi.fn().mockResolvedValue({ title: "Saved", tags: [] }),
      create: vi.fn(),
      update: vi.fn(),
      enqueue: vi.fn(),
    };
    createKnowledgeRepository.mockReturnValueOnce(repo);

    const service = createKnowledgeService();
    const result = await service.save({
      type: "url",
      content: "https://example.com",
      channel: "telegram",
    });

    expect(result.result.status).toBe("duplicate");
    expect(createKnowledgeRepository).toHaveBeenCalledOnce();
    expect(generateDigestOnSave).not.toHaveBeenCalled();
  });

  it("wires inbox service facade", async () => {
    processInboxGoal.mockResolvedValueOnce({ result: { ok: true } });
    pullInboxItems.mockResolvedValueOnce({ items: [] });

    const service = createInboxService();
    const postResult = await service.processGoal({ text: "Capture this" });
    const getResult = await service.pullItems();

    expect(postResult).toEqual({ result: { ok: true } });
    expect(getResult).toEqual({ items: [] });
    expect(processInboxGoal).toHaveBeenCalledWith({ text: "Capture this" });
    expect(pullInboxItems).toHaveBeenCalledOnce();
  });
});

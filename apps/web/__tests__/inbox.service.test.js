vi.mock("@notionhq/client", () => ({
  Client: vi.fn(class {}),
}));

import { processInboxGoal, pullInboxItems } from "../app/api/lib/services/inbox.js";
import { Client } from "@notionhq/client";

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe("inbox service", () => {
  it("writes to notion when configured", async () => {
    vi.stubEnv("NOTION_TOKEN", "ntn-test");
    vi.stubEnv("NOTION_GOALS_DATABASE_ID", "db-123");

    const create = vi.fn().mockResolvedValue({ id: "page-1" });
    Client.mockImplementation(function MockClient() {
      this.pages = { create };
    });

    const result = await processInboxGoal({
      text: "Write report",
      column: "today",
      source: "telegram",
      senderDate: "2026-04-04",
      senderTz: "UTC",
    });

    expect(result.result).toEqual({
      ok: true,
      item: { id: "page-1", text: "Write report", column: "today", source: "telegram" },
    });
    expect(create).toHaveBeenCalledOnce();
  });

  it("returns 503 when neither notion nor redis is available", async () => {
    const result = await processInboxGoal({
      text: "Write report",
      column: "today",
      source: "telegram",
    });

    expect(result).toEqual({
      error: "Both Notion and Redis unavailable",
      statusCode: 503,
    });
  });

  it("returns empty items when redis is unavailable", async () => {
    const result = await pullInboxItems();
    expect(result).toEqual({ items: [] });
  });
});

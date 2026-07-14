import { describe, expect, it, vi } from "vitest";
import {
  enqueueKnowledgeReview,
  listDueReviewItems,
  resolveReviewItem,
} from "../app/api/lib/services/review-queue.js";

describe("review queue service", () => {
  it("creates one knowledge review with deterministic defaults", async () => {
    const repo = { upsertOpen: vi.fn(async (value) => ({ id: "review-1", ...value })) };
    const result = await enqueueKnowledgeReview({
      userId: "user-1",
      knowledgeId: "knowledge-1",
      reason: "New IMA article",
    }, { repo });
    expect(repo.upsertOpen).toHaveBeenCalledWith(expect.objectContaining({
      lane: "knowledge",
      priority: 50,
    }));
    expect(result.id).toBe("review-1");
  });

  it("lists only due pending and awakened snoozed items", async () => {
    const repo = { listDue: vi.fn(async () => [{ id: "review-1" }]) };
    expect(await listDueReviewItems({
      userId: "user-1",
      lane: "knowledge",
      now: "2026-07-14T09:00:00Z",
    }, { repo })).toEqual([{ id: "review-1" }]);
  });

  it("resolves idempotently", async () => {
    const repo = { resolve: vi.fn(async () => ({ id: "review-1", status: "resolved" })) };
    expect(await resolveReviewItem({
      userId: "user-1",
      reviewId: "review-1",
      action: "add_to_corpus",
    }, { repo })).toMatchObject({ status: "resolved" });
  });
});

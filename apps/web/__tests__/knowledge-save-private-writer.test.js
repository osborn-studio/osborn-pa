import { beforeEach, afterEach, expect, it, vi } from "vitest";
vi.mock("../app/api/lib/knowledge/extract.js", () => ({ extractContent: vi.fn(), isInternalUrl: () => false }));
vi.mock("../app/api/lib/knowledge/classify.js", () => ({ classifyContent: vi.fn(), generateTitle: async () => "Synthetic note" }));
import { saveKnowledge } from "../app/api/lib/services/knowledge-save.js";
let repo, fetchMock;
beforeEach(() => {
  vi.stubEnv("INTEGRATION_TOKEN", "synthetic-private");
  vi.stubEnv("INBOX_TOKEN", "synthetic-public");
  vi.stubEnv("NEXT_PUBLIC_INBOX_TOKEN", "synthetic-public");
  fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
  repo = { create: vi.fn().mockResolvedValue({ id: "synthetic-id" }), enqueue: vi.fn().mockResolvedValue({ id: "synthetic-queue" }) };
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers(); });
const capture = () => saveKnowledge({ type: "text", content: "Synthetic engineering note", channel: "web" }, {
  repo, classifyContent: async () => ({ folder: "00-inbox", tags: [], one_line_summary: "Synthetic" }), userId: "synthetic-owner",
});
it.each(["", "   ", " synthetic-private", "synthetic-private\n"])("queues without any network call when private token is absent (%j)", async (token) => {
  vi.stubEnv("INTEGRATION_TOKEN", token); fetchMock.mockResolvedValue({ ok: true });
  const { result } = await capture();
  expect(result.status).toBe("queued");
  expect(result.materialization.direct_write_blocked_reason).toBe("private_writer_unavailable");
  expect(fetchMock).not.toHaveBeenCalled(); expect(repo.create).toHaveBeenCalledTimes(1); expect(repo.enqueue).toHaveBeenCalledTimes(1);
});
it.each(["INBOX_TOKEN", "NEXT_PUBLIC_INBOX_TOKEN"])("blocks direct writing when private token equals %s", async (name) => {
  vi.stubEnv(name, "synthetic-private"); fetchMock.mockResolvedValue({ ok: true });
  const { result } = await capture(); expect(result.status).toBe("queued");
  expect(result.materialization.direct_write_blocked_reason).toBe("private_writer_unavailable");
  expect(fetchMock).not.toHaveBeenCalled();
});
it("uses only the private credential and preserves saved semantics on success", async () => {
  fetchMock.mockResolvedValue({ ok: true });
  const { result } = await capture(); expect(result.status).toBe("saved");
  expect(result.materialization.sync_status).toBe("materialized");
  expect(result.materialization.direct_write_blocked_reason).toBeUndefined();
  expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: "error" });
  expect(fetchMock.mock.calls[0][1].headers).toBeUndefined(); // Public health probe sends no credential.
  expect(fetchMock.mock.calls[1][1]).toMatchObject({ headers: { Authorization: "Bearer synthetic-private" }, redirect: "error" });
  expect(repo.enqueue).not.toHaveBeenCalled();
});
it.each(["network", "http"])("queues exactly once after a failed write (%s), retaining canonical identity", async (kind) => {
  fetchMock.mockResolvedValueOnce({ ok: true });
  if (kind === "network") fetchMock.mockRejectedValueOnce(new Error("synthetic transport failure"));
  else fetchMock.mockResolvedValueOnce({ ok: false });
  const { result } = await capture(); expect(result.status).toBe("queued");
  expect(result.materialization.direct_write_outcome).toBe(kind === "network" ? "uncertain" : "rejected");
  expect(result.materialization.direct_write_failure).toBe(kind === "network" ? "network_or_redirect" : "http_rejected");
  expect(result.materialization.direct_write_blocked_reason).toBeUndefined();
  expect(result.canonical.id).toBe("synthetic-id"); expect(result.materialization.queue_id).toBe("synthetic-queue");
  expect(repo.create).toHaveBeenCalledTimes(1); expect(repo.enqueue).toHaveBeenCalledTimes(1);
});
it("aborts a stalled write after 10 seconds and queues once", async () => {
  vi.useFakeTimers(); fetchMock.mockResolvedValueOnce({ ok: true });
  fetchMock.mockImplementationOnce((_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("abort")), { once: true })));
  let settled = false;
  const pending = capture().then((value) => { settled = true; return value; });
  await vi.advanceTimersByTimeAsync(9999); expect(settled).toBe(false);
  await vi.advanceTimersByTimeAsync(2);
  const { result } = await pending; expect(result.status).toBe("queued"); expect(repo.enqueue).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});
it("cleans up the health timeout after a network failure", async () => {
  vi.useFakeTimers(); fetchMock.mockRejectedValueOnce(new Error("offline"));
  const { result } = await capture(); expect(result.status).toBe("queued"); expect(vi.getTimerCount()).toBe(0);
});
it("aborts a stalled health probe after 3 seconds without attempting POST", async () => {
  vi.useFakeTimers();
  fetchMock.mockImplementationOnce((_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("abort")), { once: true })));
  let settled = false;
  const pending = capture().then((value) => { settled = true; return value; });
  await vi.advanceTimersByTimeAsync(2999); expect(settled).toBe(false);
  await vi.advanceTimersByTimeAsync(2);
  expect((await pending).result.status).toBe("queued"); expect(fetchMock).toHaveBeenCalledTimes(1); expect(vi.getTimerCount()).toBe(0);
});
it("does not claim queued success if queue persistence fails", async () => {
  vi.stubEnv("INTEGRATION_TOKEN", ""); repo.enqueue.mockRejectedValueOnce(new Error("synthetic queue failure"));
  await expect(capture()).rejects.toThrow("synthetic queue failure"); expect(repo.create).toHaveBeenCalledTimes(1);
});
it("also reports direct-writer blocking on URL capture", async () => {
  vi.stubEnv("INTEGRATION_TOKEN", ""); repo.getByUrl = vi.fn().mockResolvedValue(null);
  const { result } = await saveKnowledge({ type: "url", content: "https://example.com/synthetic", channel: "web", extracted: { title: "Synthetic", content: "Synthetic engineering sample. ".repeat(4) } }, {
    repo, classifyContent: async () => ({ folder: "00-inbox", tags: [], one_line_summary: "Synthetic" }), userId: "synthetic-owner",
  });
  expect(result.status).toBe("queued"); expect(result.materialization.direct_write_blocked_reason).toBe("private_writer_unavailable");
  expect(fetchMock).not.toHaveBeenCalled(); expect(repo.enqueue).toHaveBeenCalledTimes(1);
});
it("does not POST after a rejected health probe and exposes coarse diagnostics", async () => {
  fetchMock.mockResolvedValueOnce({ ok: false });
  const { result } = await capture();
  expect(result.materialization).toMatchObject({ direct_write_outcome: "not_attempted", direct_write_failure: "http_rejected" });
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("cancels unread health and write response bodies", async () => {
  const healthCancel=vi.fn().mockResolvedValue(), writeCancel=vi.fn().mockResolvedValue();
  fetchMock.mockResolvedValueOnce({ok:true,body:{cancel:healthCancel}}).mockResolvedValueOnce({ok:true,body:{cancel:writeCancel}});
  await capture();expect(healthCancel).toHaveBeenCalledOnce();expect(writeCancel).toHaveBeenCalledOnce();
});

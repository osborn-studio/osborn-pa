// __tests__/ima-connector-token.test.js — the IMA connector's scoped bearer on /api/knowledge-save.
// The Mac connector must not hold the all-powerful INTEGRATION_TOKEN: IMA_CONNECTOR_TOKEN may only
// create or dedupe `channel: "ima"` items identified by an IMA media id, as the owner.
import { beforeEach, describe, expect, it, vi } from "vitest";

const save = vi.fn();
vi.mock("../app/api/lib/runtime/composition.js", () => ({
  createKnowledgeService: vi.fn(() => ({ save })),
}));

import { POST } from "../app/api/knowledge-save/route.js";

const SCOPED = "synthetic-ima-connector-token";
const OWNER = "00000000-0000-4000-8000-00000000000a";
const MEDIA_ID = "wechatarticle_de82146f39362de666cd25168adaa6d0_001d1f2fbef6fc4048efd3790d21e0b3";

function request(body, token = SCOPED) {
  return new Request("http://localhost:3000/api/knowledge-save", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
}

function imaBody(overrides = {}) {
  return {
    type: "url",
    content: "https://mp.weixin.qq.com/s/example",
    channel: "ima",
    extracted: { title: "Title", content: "A long enough markdown body for the article." },
    external: { id: MEDIA_ID, source_name: "IMA", imported_at: "2026-09-27T18:04:23.767Z" },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.stubEnv("INTEGRATION_TOKEN", "synthetic-private-writer");
  vi.stubEnv("INBOX_TOKEN", "synthetic-public-inbox");
  vi.stubEnv("IMA_CONNECTOR_TOKEN", SCOPED);
  vi.stubEnv("OWNER_USER_ID", OWNER);
  save.mockResolvedValue({ result: { ok: true, status: "queued" } });
});

describe("IMA connector scoped token", () => {
  it("creates an IMA item as the owner", async () => {
    const res = await POST(request(imaBody()));
    expect(res.status).toBe(200);
    expect(save).toHaveBeenCalledTimes(1);
    const [payload, options] = save.mock.calls[0];
    expect(payload).toMatchObject({ channel: "ima", external: { id: MEDIA_ID } });
    expect(options).toEqual({ userId: OWNER });
  });

  it.each([
    ["another channel", imaBody({ channel: "telegram" })],
    ["no external identity", imaBody({ external: undefined })],
    ["an external id that is not an IMA media id", imaBody({ external: { id: "../../etc/passwd" } })],
    ["an overwrite strategy", imaBody({ strategy: "overwrite" })],
    ["an ask strategy", imaBody({ strategy: "ask" })],
    ["an unexpected top-level field", { ...imaBody(), folder: "Secret/Path" }],
  ])("refuses %s with 403 before any save", async (_, body) => {
    const res = await POST(request(body));
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("IMA_CONNECTOR_SCOPE");
    expect(save).not.toHaveBeenCalled();
  });

  it("allows the idempotent strategies", async () => {
    for (const strategy of ["auto", "skip"]) {
      const res = await POST(request(imaBody({ strategy })));
      expect(res.status).toBe(200);
    }
  });

  it("fails closed when the owner is not configured", async () => {
    vi.stubEnv("OWNER_USER_ID", "");
    const res = await POST(request(imaBody()));
    expect(res.status).toBe(503);
    expect(save).not.toHaveBeenCalled();
  });

  it("is not a credential when unset", async () => {
    vi.stubEnv("IMA_CONNECTOR_TOKEN", "");
    const res = await POST(request(imaBody()));
    expect(res.status).toBe(401);
  });

  it("leaves the existing tokens unchanged", async () => {
    const res = await POST(request(imaBody({ channel: "telegram" }), "synthetic-private-writer"));
    expect(res.status).toBe(200);
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  ownerAdmin: vi.fn(),
  getOwnerTimezone: vi.fn(),
  getServiceSupabase: vi.fn(),
}));

vi.mock("../app/api/lib/auth/integration-auth.js", () => ({
  ownerAdmin: mocks.ownerAdmin,
}));
vi.mock("../app/api/lib/user-settings.js", () => ({
  getOwnerTimezone: mocks.getOwnerTimezone,
}));
vi.mock("../app/api/lib/knowledge/supabase.js", () => ({
  getServiceSupabase: mocks.getServiceSupabase,
}));

import { POST } from "../app/api/voice-diary/route.js";

function request(body) {
  return new Request("http://localhost/api/voice-diary", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function clientWith(error = null) {
  return {
    from: vi.fn(() => ({
      insert: vi.fn(async () => ({ error })),
    })),
  };
}

describe("POST /api/voice-diary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.ownerAdmin.mockResolvedValue({ ok: true, status: 200 });
    mocks.getOwnerTimezone.mockResolvedValue("Asia/Shanghai");
    mocks.getServiceSupabase.mockReturnValue(clientWith());
  });

  it("returns success only after a durable Supabase write", async () => {
    const response = await POST(request({ text: "  durable thought  " }));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ success: true, storage: "supabase" });
    expect(body.entry.text).toBe("durable thought");
  });

  it("returns 503 instead of claiming an activity-log fallback on row failure", async () => {
    mocks.getServiceSupabase.mockReturnValue(clientWith({ code: "42501", message: "denied" }));

    const response = await POST(request({ text: "private diary text" }));

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      success: false,
      code: "DIARY_PERSISTENCE_FAILED",
      error: "Diary persistence unavailable",
    });
  });

  it("returns 503 when the service client is not configured", async () => {
    mocks.getServiceSupabase.mockImplementation(() => {
      throw new Error("service role missing");
    });

    const response = await POST(request({ text: "private diary text" }));

    expect(response.status).toBe(503);
    expect((await response.json()).code).toBe("DIARY_PERSISTENCE_FAILED");
  });
});

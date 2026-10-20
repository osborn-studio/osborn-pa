// __tests__/phase0-hardening.test.js — Phase 0 止血加固（blueprint v2 §16 Phase 0）
//
// 1. /register 注册闸门：SIGNUPS_ENABLED !== 'true' 时 /register 本身放行，由页面只显示"邀请制"提示
//    （不下发注册表单）；/register/* 子路径 302 /login（纵深防御，叠加 Supabase 侧 disable_signup）。
// 2. Telegram webhook chat 白名单：webhook secret 只证明请求来自 Telegram，
//    非授权 chat 的消息必须静默忽略，不得以 owner 身份处理。

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ── 1. 注册闸门 ─────────────────────────────────────────────────────────────

describe("signups gate (middleware)", () => {
  // updateSession 的 register 闸门在创建 Supabase client 之前返回，
  // 所以这里可以用最小 request 对象做真函数调用，无网络。
  const makeRequest = (pathname) => ({
    nextUrl: { pathname },
    url: `http://localhost:3000${pathname}`,
    cookies: { getAll: () => [] },
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // Second-user §4.1: with sign-ups closed /register itself is reachable so the page can render the
  // invitation notice (the page never renders the form then); sub-paths still go to /login.
  it("lets /register through to the invitation notice when SIGNUPS_ENABLED is unset", async () => {
    vi.stubEnv("SIGNUPS_ENABLED", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("SUPABASE_URL", "");
    const { updateSession } = await import("../lib/supabase/middleware");
    const res = await updateSession(makeRequest("/register"));
    expect(res.headers.get("location")).toBeNull();
  });

  it("redirects /register/* sub-paths to /login unless SIGNUPS_ENABLED is exactly 'true'", async () => {
    for (const flag of ["", "yes"]) {
      vi.stubEnv("SIGNUPS_ENABLED", flag);
      const { updateSession } = await import("../lib/supabase/middleware");
      const res = await updateSession(makeRequest("/register/confirm"));
      expect(res.status).toBeGreaterThanOrEqual(300);
      expect(res.status).toBeLessThan(400);
      expect(res.headers.get("location")).toContain("/login");
    }
  });

  it("lets /register through when SIGNUPS_ENABLED=true", async () => {
    vi.stubEnv("SIGNUPS_ENABLED", "true");
    // Supabase env 留空 → 走 fail-open 分支，/register 属 public path，
    // 应返回普通 next() 响应而非 redirect。
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("SUPABASE_URL", "");
    const { updateSession } = await import("../lib/supabase/middleware");
    const res = await updateSession(makeRequest("/register"));
    expect(res.headers.get("location")).toBeNull();
  });

  it("does not affect /login", async () => {
    vi.stubEnv("SIGNUPS_ENABLED", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("SUPABASE_URL", "");
    const { updateSession } = await import("../lib/supabase/middleware");
    const res = await updateSession(makeRequest("/login"));
    expect(res.headers.get("location")).toBeNull();
  });
});

// ── 2. Telegram webhook 发送者授权（P0-e：按 from.id、只接受私聊、fail closed）────

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

vi.mock("../app/api/lib/stt", () => ({
  transcribeVoice: vi.fn(),
  recognizeImage: vi.fn(),
}));
// The owner has no channel_binding row yet → the env allowlist is the transition fallback.
vi.mock("../app/api/lib/knowledge/supabase.js", () => ({
  getServiceSupabase: () => ({ rpc: async () => ({ data: null, error: null }) }),
}));

describe("telegram webhook sender authorization", () => {
  beforeEach(() => {
    mockFetch.mockReset();
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, reply_text: "done" }),
    });
    vi.stubEnv("TELEGRAM_WEBHOOK_SECRET", "test-webhook-secret");
    vi.stubEnv("INBOX_TOKEN", "test-token");
    vi.stubEnv("INTEGRATION_TOKEN", "test-private-integration"); // P0-c: internal calls need the owner bearer
    vi.stubEnv("OWNER_USER_ID", "9f250d89-20be-47bc-9e69-2d8e64ee88e9");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // A private chat: Telegram's chat id equals the sender's user id.
  const makeWebhookRequest = (chatId, { type = "private", from = { id: chatId, is_bot: false } } = {}) =>
    new Request("http://localhost:3000/api/webhook", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-telegram-bot-api-secret-token": "test-webhook-secret",
      },
      body: JSON.stringify({
        message: { chat: { id: chatId, type }, ...(from ? { from } : {}), text: "hello" },
      }),
    });

  it("silently ignores messages from non-allowlisted senders (no reply, no understand call)", async () => {
    vi.stubEnv("TELEGRAM_ALLOWED_CHAT_IDS", "12345");
    const { POST } = await import("../app/api/webhook/route");
    const res = await POST(makeWebhookRequest(666));
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("processes a private-chat message from an allowlisted sender", async () => {
    vi.stubEnv("TELEGRAM_ALLOWED_CHAT_IDS", "12345,67890");
    const { POST } = await import("../app/api/webhook/route");
    await POST(makeWebhookRequest(67890));
    expect(mockFetch).toHaveBeenCalled();
  });

  it("falls back to TELEGRAM_CHAT_ID when TELEGRAM_ALLOWED_CHAT_IDS is unset", async () => {
    vi.stubEnv("TELEGRAM_ALLOWED_CHAT_IDS", "");
    vi.stubEnv("TELEGRAM_CHAT_ID", "12345");
    const { POST } = await import("../app/api/webhook/route");
    expect((await (await POST(makeWebhookRequest(999))).json()).ok).toBe(true);
    expect(mockFetch).not.toHaveBeenCalled();
    await POST(makeWebhookRequest(12345));
    expect(mockFetch).toHaveBeenCalled();
  });

  it("fails closed: no allowlist, a group chat, or a missing sender never reaches understand", async () => {
    vi.stubEnv("TELEGRAM_ALLOWED_CHAT_IDS", "");
    vi.stubEnv("TELEGRAM_CHAT_ID", "");
    const { POST } = await import("../app/api/webhook/route");
    expect((await (await POST(makeWebhookRequest(12345))).json()).ok).toBe(true);
    vi.stubEnv("TELEGRAM_ALLOWED_CHAT_IDS", "12345,-100777");
    expect((await (await POST(makeWebhookRequest(-100777, { type: "supergroup", from: { id: 12345 } }))).json()).ok).toBe(true);
    expect((await (await POST(makeWebhookRequest(12345, { from: null }))).json()).ok).toBe(true);
    expect(mockFetch).not.toHaveBeenCalled();
  });
});

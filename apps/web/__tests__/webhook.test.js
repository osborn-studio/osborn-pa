// __tests__/webhook.test.js — Telegram webhook 测试
import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock fetch（用于 callUnderstand 和 sendTelegram）
const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

const brainTodayMocks = vi.hoisted(() => ({ enqueueReceipt: vi.fn() }));

vi.mock("../app/api/lib/brain-today.js", () => ({
  isBrainTodayCallback: (query) => query?.data?.startsWith("ob1:") === true,
  parseBrainTodayCallback: (query) => ({
    receipt_id: `tgcb_${query.id}`,
    card_id: query.data.split(":")[2],
    action: query.data.split(":")[1],
  }),
  getBrainTodayMailbox: async () => ({ enqueueReceipt: brainTodayMocks.enqueueReceipt }),
}));

// Mock stt module
vi.mock("../app/api/lib/stt", () => ({
  transcribeVoice: vi.fn(),
  recognizeImage: vi.fn(),
}));

// Mock 环境变量
vi.stubEnv("TELEGRAM_WEBHOOK_SECRET", "test-webhook-secret");
vi.stubEnv("TELEGRAM_BOT_TOKEN", "123456:ABC");
vi.stubEnv("TELEGRAM_CHAT_ID", "99999");
// Phase 0 chat 白名单：本文件的测试消息都来自 chat 12345，显式授权它
vi.stubEnv("TELEGRAM_ALLOWED_CHAT_IDS", "12345");
vi.stubEnv("INBOX_TOKEN", "test-token");
// P0-c: server-to-server calls carry the owner_integration bearer, never INBOX_TOKEN.
vi.stubEnv("INTEGRATION_TOKEN", "test-private-integration");

import { POST } from "../app/api/webhook/route";
import { transcribeVoice, recognizeImage } from "../app/api/lib/stt";

function makeWebhookRequest(body, secret = "test-webhook-secret") {
  return new Request("http://localhost:3000/api/webhook", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-telegram-bot-api-secret-token": secret,
    },
    body: JSON.stringify(body),
  });
}

describe("POST /api/webhook", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFetch.mockReset();
    brainTodayMocks.enqueueReceipt.mockReset();
    brainTodayMocks.enqueueReceipt.mockResolvedValue({ status: "stored" });
  });

  it("401 无效 secret", async () => {
    const res = await POST(makeWebhookRequest({ message: {} }, "wrong-secret"));
    expect(res.status).toBe(401);
  });

  it("忽略非消息 update", async () => {
    const res = await POST(makeWebhookRequest({ update_id: 123 }));
    const json = await res.json();
    expect(json.ok).toBe(true);
  });

  it("文字消息调用 understand 并回复", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ reply_text: "遵命，已安排" }),
    });
    mockFetch.mockResolvedValueOnce({ ok: true, text: async () => "ok" });

    const res = await POST(makeWebhookRequest({
      message: { chat: { id: 12345 }, text: "明天下午三点开会" },
    }));

    const json = await res.json();
    expect(json.ok).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    const understandCall = mockFetch.mock.calls[0];
    expect(understandCall[0]).toContain("/api/understand");
    // P0-c: the internal call acts as the owner through the private bearer, never INBOX_TOKEN.
    expect(understandCall[1].headers.Authorization).toBe("Bearer test-private-integration");
  });

  it("OWNER_INTEGRATION_TOKEN takes precedence for the understand call", async () => {
    vi.stubEnv("OWNER_INTEGRATION_TOKEN", "test-owner-principal");
    try {
      mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ reply_text: "ok" }) });
      mockFetch.mockResolvedValueOnce({ ok: true, text: async () => "ok" });
      await POST(makeWebhookRequest({ message: { chat: { id: 12345 }, text: "明天下午三点开会" } }));
      expect(mockFetch.mock.calls[0][1].headers.Authorization).toBe("Bearer test-owner-principal");
    } finally {
      vi.stubEnv("OWNER_INTEGRATION_TOKEN", "");
    }
  });

  it("Today callback 通过 allowlist 后写入回执邮箱且不进入 understand", async () => {
    mockFetch.mockResolvedValueOnce({ ok: true });

    const res = await POST(makeWebhookRequest({
      callback_query: {
        id: "01J50000000000000000000001",
        data: "ob1:a:card_6fa91ccc562fb8262eb5db45c99c306a",
        message: { chat: { id: 12345 } },
      },
    }));

    expect(await res.json()).toEqual({ ok: true, brain_today: "stored" });
    expect(brainTodayMocks.enqueueReceipt).toHaveBeenCalledWith({
      receipt_id: "tgcb_01J50000000000000000000001",
      card_id: "card_6fa91ccc562fb8262eb5db45c99c306a",
      action: "a",
    });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0][0]).toContain("/answerCallbackQuery");
  });

  it("Today callback 在未配置 owner chat 白名单时 fail closed", async () => {
    vi.stubEnv("TELEGRAM_ALLOWED_CHAT_IDS", "");
    vi.stubEnv("TELEGRAM_CHAT_ID", "");
    try {
      const res = await POST(makeWebhookRequest({
        callback_query: {
          id: "01J50000000000000000000002",
          data: "ob1:a:card_6fa91ccc562fb8262eb5db45c99c306a",
          message: { chat: { id: 12345 } },
        },
      }));

      expect(await res.json()).toEqual({ ok: true });
      expect(brainTodayMocks.enqueueReceipt).not.toHaveBeenCalled();
    } finally {
      vi.stubEnv("TELEGRAM_ALLOWED_CHAT_IDS", "12345");
      vi.stubEnv("TELEGRAM_CHAT_ID", "99999");
    }
  });

  it("Today callback 在 mailbox 写失败时返回 503 让 Telegram 重试", async () => {
    brainTodayMocks.enqueueReceipt.mockRejectedValueOnce(new Error("redis unavailable"));
    mockFetch.mockResolvedValueOnce({ ok: true });

    const res = await POST(makeWebhookRequest({
      callback_query: {
        id: "01J50000000000000000000003",
        data: "ob1:s:card_6fa91ccc562fb8262eb5db45c99c306a",
        message: { chat: { id: 12345 } },
      },
    }));

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "mailbox_unavailable" });
  });

  it("语音消息 → Whisper 转文字 → 处理", async () => {
    transcribeVoice.mockResolvedValueOnce({ ok: true, text: "明天下午三点开会" });
    // sendTelegram (echo)
    mockFetch.mockResolvedValueOnce({ ok: true, text: async () => "ok" });
    // callUnderstand
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ reply_text: "遵命，已安排" }),
    });
    // sendTelegram (reply)
    mockFetch.mockResolvedValueOnce({ ok: true, text: async () => "ok" });

    const res = await POST(makeWebhookRequest({
      message: {
        chat: { id: 12345 },
        voice: { file_id: "voice123", duration: 5 },
      },
    }));

    expect((await res.json()).ok).toBe(true);
    expect(transcribeVoice).toHaveBeenCalledWith("voice123");
    // 第一个 sendTelegram 回显识别文字
    expect(mockFetch.mock.calls[0][1].body).toContain("明天下午三点开会");
  });

  it("语音识别失败返回错误消息", async () => {
    transcribeVoice.mockResolvedValueOnce({ ok: false, error: "语音识别超时" });
    mockFetch.mockResolvedValueOnce({ ok: true, text: async () => "ok" });

    const res = await POST(makeWebhookRequest({
      message: {
        chat: { id: 12345 },
        voice: { file_id: "voice123", duration: 5 },
      },
    }));

    expect((await res.json()).ok).toBe(true);
    expect(mockFetch.mock.calls[0][1].body).toContain("语音识别失败");
  });

  it("图片消息 → Vision OCR → 处理", async () => {
    recognizeImage.mockResolvedValueOnce({ ok: true, text: "明天晚上7点去万达影城看哪吒2" });
    // sendTelegram (echo)
    mockFetch.mockResolvedValueOnce({ ok: true, text: async () => "ok" });
    // callUnderstand
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ reply_text: "遵命，已安排" }),
    });
    // sendTelegram (reply)
    mockFetch.mockResolvedValueOnce({ ok: true, text: async () => "ok" });

    const res = await POST(makeWebhookRequest({
      message: {
        chat: { id: 12345 },
        photo: [
          { file_id: "small", width: 90, height: 90 },
          { file_id: "large", width: 800, height: 600 },
        ],
        caption: "电影票",
      },
    }));

    expect((await res.json()).ok).toBe(true);
    expect(recognizeImage).toHaveBeenCalledWith("large", "电影票");
    expect(mockFetch.mock.calls[0][1].body).toContain("万达影城");
  });

  it("图片识别失败返回错误消息", async () => {
    recognizeImage.mockResolvedValueOnce({ ok: false, error: "图片识别超时" });
    mockFetch.mockResolvedValueOnce({ ok: true, text: async () => "ok" });

    const res = await POST(makeWebhookRequest({
      message: {
        chat: { id: 12345 },
        photo: [{ file_id: "photo123", width: 800, height: 600 }],
      },
    }));

    expect((await res.json()).ok).toBe(true);
    expect(mockFetch.mock.calls[0][1].body).toContain("图片识别失败");
  });

  it("处理失败时发送错误消息", async () => {
    mockFetch.mockRejectedValueOnce(new Error("network error"));
    mockFetch.mockResolvedValueOnce({ ok: true, text: async () => "ok" });

    const res = await POST(makeWebhookRequest({
      message: { chat: { id: 12345 }, text: "测试" },
    }));

    expect((await res.json()).ok).toBe(true);
    const errorSend = mockFetch.mock.calls[1];
    expect(errorSend[1].body).toContain("出了点问题");
  });
});

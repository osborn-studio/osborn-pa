// __tests__/webhook.test.js — Telegram webhook 测试（P0-e：按发送者授权、只接受私聊、fail closed）
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Mock fetch（用于 callUnderstand 和 sendTelegram）
const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

const brainTodayMocks = vi.hoisted(() => ({ enqueueReceipt: vi.fn(), userForSender: vi.fn(), cardOwnership: vi.fn() }));
const db = vi.hoisted(() => ({ rpc: vi.fn() }));

vi.mock("../app/api/lib/brain-today.js", () => ({
  isBrainTodayCallback: (query) => query?.data?.startsWith("ob1:") === true,
  parseBrainTodayCallback: (query) => {
    if (!query?.from?.id) throw new Error("invalid_brain_today_callback");
    return {
      receipt_id: `tgcb_${query.id}`,
      card_id: query.data.split(":")[2],
      action: query.data.split(":")[1],
    };
  },
  getBrainTodayMailbox: async () => ({ enqueueReceipt: brainTodayMocks.enqueueReceipt, userForSender: brainTodayMocks.userForSender, cardOwnership: brainTodayMocks.cardOwnership }),
}));

// Mock stt module
vi.mock("../app/api/lib/stt", () => ({
  transcribeVoice: vi.fn(),
  recognizeImage: vi.fn(),
}));

vi.mock("../app/api/lib/knowledge/supabase.js", () => ({ getServiceSupabase: () => db }));

const OWNER = "9f250d89-20be-47bc-9e69-2d8e64ee88e9";
const OWNER_TG = 12345; // the owner's Telegram user id == the owner's private chat id
const B_TG = 67890;
const GROUP = -1001234567890;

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

// Real Telegram update shapes.
const privateChat = (id) => ({ id, type: "private", first_name: "x" });
const groupChat = { id: GROUP, type: "supergroup", title: "team" };
const from = (id) => ({ id, is_bot: false, first_name: "x" });
const text = (chat, sender, body) => ({ update_id: 1, message: { message_id: 1, date: 1, chat, from: from(sender), text: body } });
const voice = (chat, sender) => ({ update_id: 2, message: { message_id: 2, date: 1, chat, from: from(sender), voice: { file_id: "voice123", duration: 5 } } });
const callback = (chat, sender, data = "ob1:a:card_6fa91ccc562fb8262eb5db45c99c306a", id = "01J50000000000000000000001") =>
  ({ update_id: 3, callback_query: { id, from: from(sender), chat_instance: "1", data, message: { message_id: 3, date: 1, chat } } });

// channel_binding_for → the owner's binding row (null = no row → env fallback), or an error.
const binding = (row) => db.rpc.mockImplementation(async (name) => {
  if (name === "channel_binding_for") return row instanceof Error ? { data: null, error: { message: "down" } } : { data: row, error: null };
  return { data: null, error: { message: `unexpected rpc ${name}` } };
});
const understandOk = () => mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ reply_text: "遵命，已安排" }) });
const sendOk = () => mockFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ ok: true, result: { message_id: 1 } }), text: async () => "ok" });
const noDownstream = () => {
  expect(mockFetch).not.toHaveBeenCalled();
  expect(transcribeVoice).not.toHaveBeenCalled();
  expect(recognizeImage).not.toHaveBeenCalled();
  expect(brainTodayMocks.enqueueReceipt).not.toHaveBeenCalled();
};

describe("POST /api/webhook", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFetch.mockReset();
    db.rpc.mockReset();
    brainTodayMocks.enqueueReceipt.mockReset();
    brainTodayMocks.enqueueReceipt.mockResolvedValue({ status: "stored" });
    // No per-user history for the sender (cards sent before the upgrade): the owner path, card 'unknown' is the owner's.
    brainTodayMocks.userForSender.mockReset(); brainTodayMocks.userForSender.mockResolvedValue(null);
    brainTodayMocks.cardOwnership.mockReset(); brainTodayMocks.cardOwnership.mockResolvedValue("unknown");
    vi.stubEnv("TELEGRAM_WEBHOOK_SECRET", "test-webhook-secret");
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "123456:ABC");
    vi.stubEnv("OWNER_USER_ID", OWNER);
    // Transition configuration: the owner is not bound yet; the env allowlist names the owner's chat.
    vi.stubEnv("TELEGRAM_CHAT_ID", String(OWNER_TG));
    vi.stubEnv("TELEGRAM_ALLOWED_CHAT_IDS", `${OWNER_TG},${GROUP}`);
    vi.stubEnv("INBOX_TOKEN", "test-token");
    // P0-c: server-to-server calls carry the owner_integration bearer, never INBOX_TOKEN.
    vi.stubEnv("INTEGRATION_TOKEN", "test-private-integration");
    binding(null);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("401 无效 secret", async () => {
    const res = await POST(makeWebhookRequest({ message: {} }, "wrong-secret"));
    expect(res.status).toBe(401);
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("忽略非消息 update", async () => {
    const res = await POST(makeWebhookRequest({ update_id: 123 }));
    expect((await res.json()).ok).toBe(true);
    noDownstream();
  });

  describe("owner 在私聊（过渡期：白名单回退）", () => {
    it("文字消息调用 understand 并回复到私聊", async () => {
      understandOk(); sendOk();
      const res = await POST(makeWebhookRequest(text(privateChat(OWNER_TG), OWNER_TG, "明天下午三点开会")));
      expect((await res.json()).ok).toBe(true);
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(mockFetch.mock.calls[0][0]).toContain("/api/understand");
      expect(JSON.parse(mockFetch.mock.calls[1][1].body).chat_id).toBe(String(OWNER_TG));
      expect(db.rpc).toHaveBeenCalledWith("channel_binding_for", { p_user: OWNER, p_channel: "telegram" });
      // P0-c: the internal call acts as the owner through the private bearer, never INBOX_TOKEN.
      expect(mockFetch.mock.calls[0][1].headers.Authorization).toBe("Bearer test-private-integration");
    });

    it("OWNER_INTEGRATION_TOKEN takes precedence for the understand call", async () => {
      vi.stubEnv("OWNER_INTEGRATION_TOKEN", "test-owner-principal");
      understandOk(); sendOk();
      await POST(makeWebhookRequest(text(privateChat(OWNER_TG), OWNER_TG, "明天下午三点开会")));
      expect(mockFetch.mock.calls[0][1].headers.Authorization).toBe("Bearer test-owner-principal");
    });

    it("语音消息 → Whisper 转文字 → 处理", async () => {
      transcribeVoice.mockResolvedValueOnce({ ok: true, text: "明天下午三点开会" });
      sendOk(); understandOk(); sendOk();
      const res = await POST(makeWebhookRequest(voice(privateChat(OWNER_TG), OWNER_TG)));
      expect((await res.json()).ok).toBe(true);
      expect(transcribeVoice).toHaveBeenCalledWith("voice123");
      expect(mockFetch.mock.calls[0][1].body).toContain("明天下午三点开会");
    });

    it("语音识别失败返回错误消息", async () => {
      transcribeVoice.mockResolvedValueOnce({ ok: false, error: "语音识别超时" });
      sendOk();
      const res = await POST(makeWebhookRequest(voice(privateChat(OWNER_TG), OWNER_TG)));
      expect((await res.json()).ok).toBe(true);
      expect(mockFetch.mock.calls[0][1].body).toContain("语音识别失败");
    });

    it("图片消息 → Vision OCR → 处理，识别失败返回错误消息", async () => {
      recognizeImage.mockResolvedValueOnce({ ok: true, text: "明天晚上7点去万达影城看哪吒2" });
      sendOk(); understandOk(); sendOk();
      const photo = (caption) => ({ update_id: 4, message: { message_id: 4, date: 1, chat: privateChat(OWNER_TG), from: from(OWNER_TG), caption,
        photo: [{ file_id: "small", width: 90, height: 90 }, { file_id: "large", width: 800, height: 600 }] } });
      expect((await (await POST(makeWebhookRequest(photo("电影票")))).json()).ok).toBe(true);
      expect(recognizeImage).toHaveBeenCalledWith("large", "电影票");
      expect(mockFetch.mock.calls[0][1].body).toContain("万达影城");
      mockFetch.mockReset();
      recognizeImage.mockResolvedValueOnce({ ok: false, error: "图片识别超时" });
      sendOk();
      expect((await (await POST(makeWebhookRequest(photo()))).json()).ok).toBe(true);
      expect(mockFetch.mock.calls[0][1].body).toContain("图片识别失败");
    });

    it("处理失败时发送错误消息", async () => {
      mockFetch.mockRejectedValueOnce(new Error("network error"));
      sendOk();
      const res = await POST(makeWebhookRequest(text(privateChat(OWNER_TG), OWNER_TG, "测试")));
      expect((await res.json()).ok).toBe(true);
      expect(mockFetch.mock.calls[1][1].body).toContain("出了点问题");
    });

    it("Today callback 写入回执邮箱且不进入 understand", async () => {
      sendOk();
      const res = await POST(makeWebhookRequest(callback(privateChat(OWNER_TG), OWNER_TG)));
      expect(await res.json()).toEqual({ ok: true, brain_today: "stored" });
      expect(brainTodayMocks.enqueueReceipt).toHaveBeenCalledWith({
        receipt_id: "tgcb_01J50000000000000000000001",
        card_id: "card_6fa91ccc562fb8262eb5db45c99c306a",
        action: "a",
      }, OWNER);
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch.mock.calls[0][0]).toContain("/answerCallbackQuery");
    });

    it("Today callback 在 mailbox 写失败时返回 503 让 Telegram 重试", async () => {
      brainTodayMocks.enqueueReceipt.mockRejectedValueOnce(new Error("redis unavailable"));
      sendOk();
      const res = await POST(makeWebhookRequest(callback(privateChat(OWNER_TG), OWNER_TG, "ob1:s:card_6fa91ccc562fb8262eb5db45c99c306a", "01J50000000000000000000003")));
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: "mailbox_unavailable" });
    });
  });

  describe("owner 已绑定（channel_binding 存在）", () => {
    it("绑定的发送者在私聊里正常工作；白名单不再参与授权", async () => {
      binding({ external_id: String(OWNER_TG), verified_at: "2026-10-11T00:00:00Z" });
      vi.stubEnv("TELEGRAM_ALLOWED_CHAT_IDS", ""); vi.stubEnv("TELEGRAM_CHAT_ID", "");
      understandOk(); sendOk();
      expect((await (await POST(makeWebhookRequest(text(privateChat(OWNER_TG), OWNER_TG, "hi")))).json()).ok).toBe(true);
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it("白名单里的其他发送者被拒绝：绑定一旦存在，env 白名单被忽略", async () => {
      binding({ external_id: String(OWNER_TG), verified_at: "2026-10-11T00:00:00Z" });
      vi.stubEnv("TELEGRAM_ALLOWED_CHAT_IDS", `${OWNER_TG},${B_TG}`);
      expect(await (await POST(makeWebhookRequest(text(privateChat(B_TG), B_TG, "hi")))).json()).toEqual({ ok: true });
      expect(await (await POST(makeWebhookRequest(callback(privateChat(B_TG), B_TG)))).json()).toEqual({ ok: true });
      noDownstream();
    });

    it("绑定行存在但未验证（external_id 被改动）→ 拒绝，且不回退白名单", async () => {
      binding({ external_id: String(OWNER_TG), verified_at: null });
      expect(await (await POST(makeWebhookRequest(text(privateChat(OWNER_TG), OWNER_TG, "hi")))).json()).toEqual({ ok: true });
      noDownstream();
    });

    it("绑定查询不可用 → 503（fail closed，让 Telegram 重试），零下游调用", async () => {
      binding(new Error("down"));
      expect((await POST(makeWebhookRequest(text(privateChat(OWNER_TG), OWNER_TG, "hi")))).status).toBe(503);
      expect((await POST(makeWebhookRequest(callback(privateChat(OWNER_TG), OWNER_TG)))).status).toBe(503);
      noDownstream();
    });
  });

  describe("B（非 owner）在被允许的群里：零下游调用、零付费、零回执、零回复", () => {
    it.each([
      ["文字", () => text(groupChat, B_TG, "明天下午三点开会")],
      ["语音", () => voice(groupChat, B_TG)],
      ["回调", () => callback(groupChat, B_TG)],
      ["owner 自己在群里的文字", () => text(groupChat, OWNER_TG, "hi")],
      ["owner 自己在群里的回调", () => callback(groupChat, OWNER_TG)],
    ])("%s", async (_, update) => {
      const res = await POST(makeWebhookRequest(update()));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
      noDownstream();
      // Group traffic never reaches the binding lookup either.
      expect(db.rpc).not.toHaveBeenCalled();
    });

    it("B 在自己的私聊里也被拒绝（发送者不是 owner）", async () => {
      expect(await (await POST(makeWebhookRequest(text(privateChat(B_TG), B_TG, "hi")))).json()).toEqual({ ok: true });
      expect(await (await POST(makeWebhookRequest(voice(privateChat(B_TG), B_TG)))).json()).toEqual({ ok: true });
      expect(await (await POST(makeWebhookRequest(callback(privateChat(B_TG), B_TG)))).json()).toEqual({ ok: true });
      noDownstream();
    });

    it("匿名/频道/bot 发送者与缺失 from 一律拒绝，即使 chat 是 owner 的私聊", async () => {
      const updates = [
        { message: { chat: privateChat(OWNER_TG), text: "hi" } },
        { message: { chat: privateChat(OWNER_TG), from: { id: OWNER_TG, is_bot: true }, text: "hi" } },
        { message: { chat: privateChat(OWNER_TG), sender_chat: { id: OWNER_TG, type: "channel" }, text: "hi" } },
        { message: { chat: privateChat(OWNER_TG), from: { id: "not-a-number" }, text: "hi" } },
        { callback_query: { id: "01J50000000000000000000001", data: "ob1:a:card_6fa91ccc562fb8262eb5db45c99c306a", message: { chat: privateChat(OWNER_TG) } } },
      ];
      for (const update of updates) expect(await (await POST(makeWebhookRequest(update))).json()).toEqual({ ok: true });
      noDownstream();
    });
  });

  describe("配置缺失：白名单为空且没有绑定 → 拒绝一切普通消息", () => {
    it.each([
      ["未设置", undefined],
      ["空字符串", ""],
      ["只有分隔符", " , "],
    ])("TELEGRAM_ALLOWED_CHAT_IDS/TELEGRAM_CHAT_ID %s", async (_, value) => {
      if (value === undefined) { vi.stubEnv("TELEGRAM_ALLOWED_CHAT_IDS", undefined); vi.stubEnv("TELEGRAM_CHAT_ID", undefined); }
      else { vi.stubEnv("TELEGRAM_ALLOWED_CHAT_IDS", value); vi.stubEnv("TELEGRAM_CHAT_ID", value); }
      expect(await (await POST(makeWebhookRequest(text(privateChat(OWNER_TG), OWNER_TG, "hi")))).json()).toEqual({ ok: true });
      expect(await (await POST(makeWebhookRequest(voice(privateChat(OWNER_TG), OWNER_TG)))).json()).toEqual({ ok: true });
      expect(await (await POST(makeWebhookRequest(callback(privateChat(OWNER_TG), OWNER_TG)))).json()).toEqual({ ok: true });
      noDownstream();
    });

    it("OWNER_USER_ID 缺失 → 拒绝（没有可对照的 owner）", async () => {
      vi.stubEnv("OWNER_USER_ID", "");
      expect(await (await POST(makeWebhookRequest(text(privateChat(OWNER_TG), OWNER_TG, "hi")))).json()).toEqual({ ok: true });
      noDownstream();
      expect(db.rpc).not.toHaveBeenCalled();
    });

    it("白名单只含群 id 时，owner 私聊也被拒绝（发送者必须在名单里）", async () => {
      vi.stubEnv("TELEGRAM_ALLOWED_CHAT_IDS", String(GROUP)); vi.stubEnv("TELEGRAM_CHAT_ID", "");
      expect(await (await POST(makeWebhookRequest(text(privateChat(OWNER_TG), OWNER_TG, "hi")))).json()).toEqual({ ok: true });
      noDownstream();
    });
  });

  describe("owner 发来的链接 → 存入知识库（不经过 understand）", () => {
    const saveOk = (body) => mockFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => body });
    const saveCall = () => mockFetch.mock.calls.find(([u]) => String(u).includes("/api/knowledge-save"));
    const replies = () => mockFetch.mock.calls.filter(([u]) => String(u).includes("api.telegram.org")).map(([, o]) => JSON.parse(o.body).text);
    const withEntities = (update, entities, key = "entities") => ({ ...update, message: { ...update.message, [key]: entities } });

    it("x.com 链接直接保存为 url，带 owner 集成凭据，回复标题", async () => {
      saveOk({ ok: true, status: "saved", title: "A thread about memory", tags: ["learning"] }); sendOk();
      const res = await POST(makeWebhookRequest(text(privateChat(OWNER_TG), OWNER_TG, "https://x.com/someone/status/1844?s=46&t=abc")));
      expect((await res.json()).ok).toBe(true);
      const [, init] = saveCall();
      expect(init.headers.Authorization).toBe("Bearer test-private-integration");
      expect(JSON.parse(init.body)).toEqual({ type: "url", content: "https://x.com/someone/status/1844?s=46&t=abc", channel: "telegram" });
      expect(mockFetch.mock.calls.some(([u]) => String(u).includes("/api/understand"))).toBe(false);
      expect(replies()[0]).toContain("A thread about memory");
      expect(replies()[0]).toContain("已保存");
    });

    it("链接夹在文字里时去掉结尾的中文标点", async () => {
      saveOk({ ok: true, status: "queued", title: "t" }); sendOk();
      await POST(makeWebhookRequest(text(privateChat(OWNER_TG), OWNER_TG, "这篇值得看 https://example.com/post/9。")));
      expect(JSON.parse(saveCall()[1].body).content).toBe("https://example.com/post/9");
    });

    it("超链接（text_link）用实体里的真实地址", async () => {
      saveOk({ ok: true, status: "saved", title: "t" }); sendOk();
      const update = withEntities(text(privateChat(OWNER_TG), OWNER_TG, "点这里看原文"), [{ type: "text_link", offset: 0, length: 6, url: "https://x.com/a/status/7" }]);
      await POST(makeWebhookRequest(update));
      expect(JSON.parse(saveCall()[1].body).content).toBe("https://x.com/a/status/7");
    });

    it("url 实体按 UTF-16 偏移截取（前面有 emoji 也不偏）", async () => {
      saveOk({ ok: true, status: "saved", title: "t" }); sendOk();
      const body = "🔥🔥 https://x.com/b/status/8 好文";
      const offset = body.indexOf("https");
      const update = withEntities(text(privateChat(OWNER_TG), OWNER_TG, body), [{ type: "url", offset, length: "https://x.com/b/status/8".length }]);
      await POST(makeWebhookRequest(update));
      expect(JSON.parse(saveCall()[1].body).content).toBe("https://x.com/b/status/8");
    });

    it("转发的消息同样保存", async () => {
      saveOk({ ok: true, status: "saved", title: "t" }); sendOk();
      const update = text(privateChat(OWNER_TG), OWNER_TG, "https://x.com/c/status/9");
      update.message.forward_origin = { type: "user", sender_user_name: "someone", date: 1 };
      await POST(makeWebhookRequest(update));
      expect(saveCall()).toBeTruthy();
    });

    it("图片说明里的链接保存链接，不做 OCR", async () => {
      saveOk({ ok: true, status: "saved", title: "t" }); sendOk();
      const update = { update_id: 5, message: { message_id: 5, date: 1, chat: privateChat(OWNER_TG), from: from(OWNER_TG), photo: [{ file_id: "p1" }], caption: "https://x.com/d/status/10" } };
      await POST(makeWebhookRequest(update));
      expect(JSON.parse(saveCall()[1].body).content).toBe("https://x.com/d/status/10");
      expect(recognizeImage).not.toHaveBeenCalled();
    });

    it("已保存过 → 提示重复", async () => {
      saveOk({ ok: true, status: "duplicate", title: "Old one" }); sendOk();
      await POST(makeWebhookRequest(text(privateChat(OWNER_TG), OWNER_TG, "https://x.com/e/status/11")));
      expect(replies()[0]).toContain("已经保存过");
      expect(replies()[0]).toContain("Old one");
    });

    it("保存失败 → 回复失败原因，不改走 understand", async () => {
      mockFetch.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({ error: "boom", code: "EXTRACT_FAILED" }) }); sendOk();
      await POST(makeWebhookRequest(text(privateChat(OWNER_TG), OWNER_TG, "https://x.com/f/status/12")));
      expect(replies()[0]).toContain("链接保存失败");
      expect(replies()[0]).toContain("EXTRACT_FAILED");
      expect(mockFetch.mock.calls.some(([u]) => String(u).includes("/api/understand"))).toBe(false);
    });

    it("没有 owner 集成凭据时不保存、直接说明", async () => {
      vi.stubEnv("INTEGRATION_TOKEN", ""); vi.stubEnv("OWNER_INTEGRATION_TOKEN", ""); sendOk();
      await POST(makeWebhookRequest(text(privateChat(OWNER_TG), OWNER_TG, "https://x.com/g/status/13")));
      expect(saveCall()).toBeUndefined();
      expect(replies()[0]).toContain("链接保存失败");
    });

    it("非 http(s) 链接不算链接，照常走 understand", async () => {
      understandOk(); sendOk();
      await POST(makeWebhookRequest(text(privateChat(OWNER_TG), OWNER_TG, "明天下午三点开会 ftp://example.com/x")));
      expect(saveCall()).toBeUndefined();
      expect(mockFetch.mock.calls[0][0]).toContain("/api/understand");
    });

    it("没有 APP_URL 时链接保存发往当前部署（VERCEL_URL），不发往生产", async () => {
      vi.stubEnv("APP_URL", ""); vi.stubEnv("VERCEL_URL", "pa-preview-abc.vercel.app");
      saveOk({ ok: true, status: "saved", title: "t" }); sendOk();
      await POST(makeWebhookRequest(text(privateChat(OWNER_TG), OWNER_TG, "https://x.com/i/status/15")));
      expect(String(saveCall()[0])).toBe("https://pa-preview-abc.vercel.app/api/knowledge-save");
    });

    it("非 owner 发来的链接：零下游调用", async () => {
      await POST(makeWebhookRequest(text(privateChat(B_TG), B_TG, "https://x.com/h/status/14")));
      noDownstream();
    });
  });

  describe("/link <code>（私聊，owner 门之前）", () => {
    const linkRpc = (result) => db.rpc.mockImplementation(async (name, args) => {
      if (name === "channel_link_complete") return result instanceof Error ? { data: null, error: { message: "down" } } : { data: result(args), error: null };
      return { data: null, error: { message: `unexpected rpc ${name}` } };
    });
    const NONCE = "Qm9vdHN0cmFwLW5vbmNlLTEyMzQ1Njc4OTAxMjM0NTY3ODk";

    it("有效码：以发送者 id 消费一次性码，回复确认，不进入 understand，不查 owner 绑定", async () => {
      linkRpc((args) => ({ ok: true, user_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", channel: "telegram", external_id: args.p_external_id, verified_at: "2026-10-11T00:00:00Z" }));
      vi.stubEnv("TELEGRAM_ALLOWED_CHAT_IDS", ""); vi.stubEnv("TELEGRAM_CHAT_ID", ""); // B is nobody to the owner gate
      sendOk();
      const res = await POST(makeWebhookRequest(text(privateChat(B_TG), B_TG, `/link ${NONCE}`)));
      expect(await res.json()).toEqual({ ok: true, link: "linked" });
      expect(db.rpc).toHaveBeenCalledTimes(1);
      expect(db.rpc).toHaveBeenCalledWith("channel_link_complete", { p_channel: "telegram", p_nonce: NONCE, p_external_id: String(B_TG) });
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(mockFetch.mock.calls[0][0]).toContain("/sendMessage");
      const sent = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(sent.chat_id).toBe(String(B_TG));
      expect(sent.text).toContain("已绑定");
      expect(transcribeVoice).not.toHaveBeenCalled();
    });

    it("过期/未知/已使用的码：拒绝并回复重新生成；码从不出现在回复里", async () => {
      linkRpc(() => ({ ok: false, code: "CHANNEL_LINK_INVALID" }));
      sendOk();
      const res = await POST(makeWebhookRequest(text(privateChat(B_TG), B_TG, `/link ${NONCE}`)));
      expect(await res.json()).toEqual({ ok: true, link: "rejected" });
      const sent = JSON.parse(mockFetch.mock.calls[0][1].body);
      expect(sent.text).toContain("无效或已过期");
      expect(sent.text).not.toContain(NONCE);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it("已被另一个账号绑定的 Telegram：明确提示冲突", async () => {
      linkRpc(() => ({ ok: false, code: "CHANNEL_BINDING_CONFLICT" }));
      sendOk();
      expect(await (await POST(makeWebhookRequest(text(privateChat(B_TG), B_TG, `/link ${NONCE}`)))).json()).toEqual({ ok: true, link: "rejected" });
      expect(JSON.parse(mockFetch.mock.calls[0][1].body).text).toContain("另一个 PA 账号");
    });

    it("格式不合法的码在调用数据库之前就被拒绝", async () => {
      sendOk();
      expect(await (await POST(makeWebhookRequest(text(privateChat(B_TG), B_TG, "/link short")))).json()).toEqual({ ok: true, link: "rejected" });
      expect(db.rpc).not.toHaveBeenCalled();
    });

    it("绑定服务不可用：回复稍后重试，不抛错", async () => {
      linkRpc(new Error("down"));
      sendOk();
      expect(await (await POST(makeWebhookRequest(text(privateChat(B_TG), B_TG, `/link ${NONCE}`)))).json()).toEqual({ ok: true, link: "unavailable" });
      expect(JSON.parse(mockFetch.mock.calls[0][1].body).text).toContain("稍后重试");
    });

    it("/link 不带码 → 用法提示；/link@bot 形式也识别", async () => {
      sendOk();
      expect(await (await POST(makeWebhookRequest(text(privateChat(B_TG), B_TG, "/link")))).json()).toEqual({ ok: true, link: "usage" });
      expect(JSON.parse(mockFetch.mock.calls[0][1].body).text).toContain("用法");
      linkRpc(() => ({ ok: true, user_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", external_id: String(B_TG), verified_at: "x" }));
      sendOk();
      expect(await (await POST(makeWebhookRequest(text(privateChat(B_TG), B_TG, `/link@osborn_pa_bot ${NONCE}`)))).json()).toEqual({ ok: true, link: "linked" });
    });

    it("群里的 /link 被静默忽略；owner 在私聊发 /link 也走 link 分支而不是 understand", async () => {
      expect(await (await POST(makeWebhookRequest(text(groupChat, B_TG, `/link ${NONCE}`)))).json()).toEqual({ ok: true });
      noDownstream(); expect(db.rpc).not.toHaveBeenCalled();
      linkRpc(() => ({ ok: true, user_id: OWNER, external_id: String(OWNER_TG), verified_at: "x" }));
      sendOk();
      expect(await (await POST(makeWebhookRequest(text(privateChat(OWNER_TG), OWNER_TG, `/link ${NONCE}`)))).json()).toEqual({ ok: true, link: "linked" });
      expect(mockFetch.mock.calls.some(([url]) => String(url).includes("/api/understand"))).toBe(false);
    });

    it("/link 的发送者缺失或是 bot → 拒绝，不调用数据库", async () => {
      expect(await (await POST(makeWebhookRequest({ message: { chat: privateChat(B_TG), text: `/link ${NONCE}` } }))).json()).toEqual({ ok: true, link: "rejected" });
      expect(await (await POST(makeWebhookRequest({ message: { chat: privateChat(B_TG), from: { id: B_TG, is_bot: true }, text: `/link ${NONCE}` } }))).json()).toEqual({ ok: true, link: "rejected" });
      expect(db.rpc).not.toHaveBeenCalled();
      noDownstream();
    });
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  createBrainTodayMailbox,
  parseBrainTodayCallback,
} from "../app/api/lib/brain-today.js";
import {
  answerTelegramCallback,
  sendTelegram,
  sendTelegramMessage,
} from "../app/api/lib/telegram.js";
import {
  handleBrainTodayGet,
  handleBrainTodayPost,
} from "../app/api/brain-today/route.js";

class FakeRedis {
  constructor() {
    this.values = new Map();
    this.lists = new Map();
  }

  async get(key) {
    return this.values.get(key) ?? null;
  }

  async set(key, value, options = {}) {
    if (options.nx && this.values.has(key)) return null;
    this.values.set(key, value);
    return "OK";
  }

  async del(key) {
    this.values.delete(key);
    this.lists.delete(key);
  }

  async lpush(key, value) {
    const list = this.lists.get(key) ?? [];
    list.unshift(value);
    this.lists.set(key, list);
  }

  async ltrim(key, start, end) {
    const list = this.lists.get(key) ?? [];
    this.lists.set(key, list.slice(start, end + 1));
  }

  async lrange(key, start, end) {
    const list = this.lists.get(key) ?? [];
    return list.slice(start, end < 0 ? undefined : end + 1);
  }

  async expire() {}
}

const OWNER = "9f250d89-20be-47bc-9e69-2d8e64ee88e9";

// The owner's delivery destination (env fallback while never bound; see channel-binding.js).
const destination = async () => ({ chatId: "99999", source: "env_fallback" });

const payload = {
  schema_version: "osborn-brain-telegram-message-v1",
  idempotency_key: "brain-today:2026-07-18:card_6fa91ccc562fb8262eb5db45c99c306a",
  text: "OSBORN BRAIN · 1/1\n证据缺口",
  buttons: [
    {
      label: "仍重要",
      callback_data: "ob1:a:card_6fa91ccc562fb8262eb5db45c99c306a",
    },
  ],
};

function request(method, body = undefined) {
  return new Request("https://humaner.example/api/brain-today", {
    method,
    headers: { authorization: "Bearer test-cron-secret", "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe("OSBORN Brain Today PA bridge", () => {
  let redis;
  let mailbox;

  beforeEach(() => {
    vi.stubEnv("OWNER_USER_ID", OWNER);
    redis = new FakeRedis();
    mailbox = createBrainTodayMailbox({
      redis,
      now: () => "2026-07-18T17:02:00.000Z",
    });
  });

  it("sends once and returns the stored Telegram message for an idempotent retry", async () => {
    const send = vi.fn().mockResolvedValue({ ok: true, messageId: "901" });
    const deps = { authenticate: () => true, destination, getMailbox: async () => mailbox, send };

    const first = await handleBrainTodayPost(request("POST", payload), deps);
    const duplicate = await handleBrainTodayPost(request("POST", payload), deps);

    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ ok: true, status: "delivered", message_id: "901" });
    expect(await duplicate.json()).toEqual({
      ok: true,
      status: "duplicate",
      message_id: "901",
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toBe(payload.text);
    expect(send.mock.calls[0][1]).toEqual({
      chatId: "99999",
      parseMode: null,
      requireMessageId: true,
      replyMarkup: {
        inline_keyboard: [[{ text: "仍重要", callback_data: payload.buttons[0].callback_data }]],
      },
    });
  });

  it("releases a reservation only when Telegram explicitly rejects before sending", async () => {
    const failed = await handleBrainTodayPost(request("POST", payload), {
      authenticate: () => true, destination,
      getMailbox: async () => mailbox,
      send: vi.fn().mockResolvedValue({ ok: false, retrySafe: true }),
    });
    const retrySend = vi.fn().mockResolvedValue({ ok: true, messageId: "902" });
    const retried = await handleBrainTodayPost(request("POST", payload), {
      authenticate: () => true, destination,
      getMailbox: async () => mailbox,
      send: retrySend,
    });

    expect(failed.status).toBe(503);
    expect(await failed.json()).toEqual({ error: "telegram_unavailable" });
    expect(retried.status).toBe(200);
    expect(retrySend).toHaveBeenCalledTimes(1);
  });

  it("holds a transport-uncertain send instead of risking a duplicate retry", async () => {
    const send = vi.fn().mockRejectedValue(new Error("response lost"));
    const deps = { authenticate: () => true, destination, getMailbox: async () => mailbox, send };

    const first = await handleBrainTodayPost(request("POST", payload), deps);
    const retry = await handleBrainTodayPost(request("POST", payload), deps);

    expect(first.status).toBe(503);
    expect(await first.json()).toEqual({ error: "delivery_state_unavailable" });
    expect(retry.status).toBe(409);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("holds an uncertain acknowledged delivery instead of sending a duplicate", async () => {
    const uncertainMailbox = {
      ...mailbox,
      completeDelivery: vi.fn().mockRejectedValue(new Error("redis unavailable")),
    };
    const send = vi.fn().mockResolvedValue({ ok: true, messageId: "903" });
    const deps = {
      authenticate: () => true, destination,
      getMailbox: async () => uncertainMailbox,
      send,
    };

    const first = await handleBrainTodayPost(request("POST", payload), deps);
    const retry = await handleBrainTodayPost(request("POST", payload), deps);

    expect(first.status).toBe(503);
    expect(await first.json()).toEqual({ error: "delivery_state_unavailable" });
    expect(retry.status).toBe(409);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("stores a fixed callback receipt and returns the bounded mailbox without deleting it", async () => {
    const parsed = parseBrainTodayCallback({
      id: "01J50000000000000000000001",
      from: { id: 99999 },
      data: "ob1:d:card_6fa91ccc562fb8262eb5db45c99c306a",
    });
    await mailbox.enqueueReceipt(parsed, OWNER);
    await mailbox.enqueueReceipt(parsed, OWNER);

    const response = await handleBrainTodayGet(request("GET"), {
      authenticate: () => true, destination,
      getMailbox: async () => mailbox,
    });

    expect(await response.json()).toEqual({
      ok: true,
      receipts: [
        {
          receipt_id: "tgcb_01J50000000000000000000001",
          card_id: "card_6fa91ccc562fb8262eb5db45c99c306a",
          action: "d",
          occurred_at: "2026-07-18T17:02:00.000Z",
        },
      ],
    });
    expect((await mailbox.listReceipts(OWNER)).length).toBe(1);
  });

  it("accepts the fixed undo callback and a five-button Today message", async () => {
    const parsed = parseBrainTodayCallback({
      id: "01J50000000000000000000002",
      from: { id: 99999 },
      data: "ob1:u:card_6fa91ccc562fb8262eb5db45c99c306a",
    });
    expect(parsed).toEqual({
      receipt_id: "tgcb_01J50000000000000000000002",
      card_id: "card_6fa91ccc562fb8262eb5db45c99c306a",
      action: "u",
    });
    // A callback without an identifiable sender (anonymous, bot, missing from) is never a receipt.
    for (const from of [undefined, {}, { id: "abc" }, { id: 99999, is_bot: true }]) {
      expect(() => parseBrainTodayCallback({ id: "01J50000000000000000000002", from, data: "ob1:u:card_6fa91ccc562fb8262eb5db45c99c306a" }))
        .toThrow("invalid_brain_today_callback");
    }
    const buttons = ["o", "a", "s", "d", "u"].map((action) => ({
      label: action === "u" ? "撤销" : action,
      callback_data: `ob1:${action}:card_6fa91ccc562fb8262eb5db45c99c306a`,
    }));
    const send = vi.fn().mockResolvedValue({ ok: true, messageId: "904" });

    const response = await handleBrainTodayPost(request("POST", { ...payload, buttons }), {
      authenticate: () => true, destination,
      getMailbox: async () => mailbox,
      send,
    });
    await mailbox.enqueueReceipt(parsed, OWNER);

    expect(response.status).toBe(200);
    expect(parsed).toEqual({
      receipt_id: "tgcb_01J50000000000000000000002",
      card_id: "card_6fa91ccc562fb8262eb5db45c99c306a",
      action: "u",
    });
    expect(await mailbox.listReceipts(OWNER)).toEqual([
      {
        ...parsed,
        occurred_at: "2026-07-18T17:02:00.000Z",
      },
    ]);
    expect(send.mock.calls[0][1].replyMarkup.inline_keyboard[0]).toHaveLength(5);
  });

  it("delivers to the owner's verified binding and sends nothing without one (P0-e §3.4)", async () => {
    const send = vi.fn().mockResolvedValue({ ok: true, messageId: "903" });
    const base = { authenticate: () => true, getMailbox: async () => mailbox, send };
    const unbound = await handleBrainTodayPost(request("POST", payload), { ...base, destination: async () => null });
    expect(unbound.status).toBe(503);
    expect(await unbound.json()).toEqual({ error: "no_channel_binding" });
    const broken = await handleBrainTodayPost(request("POST", payload), { ...base, destination: async () => { throw new Error("down"); } });
    expect(broken.status).toBe(503);
    expect(await broken.json()).toEqual({ error: "binding_unavailable" });
    expect(send).not.toHaveBeenCalled();
    // Nothing was reserved: the same card still delivers once a binding exists, to the bound chat.
    const bound = await handleBrainTodayPost(request("POST", payload), { ...base, destination: async () => ({ chatId: "31337", source: "binding" }) });
    expect(await bound.json()).toEqual({ ok: true, status: "delivered", message_id: "903" });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][1].chatId).toBe("31337");
  });

  it("fails closed for unauthorized, malformed, or unavailable-idempotency requests", async () => {
    const send = vi.fn();
    const unauthorized = await handleBrainTodayPost(request("POST", payload), {
      authenticate: () => false,
      getMailbox: async () => mailbox,
      send,
    });
    const malformed = await handleBrainTodayPost(
      request("POST", { ...payload, extra: "not allowed" }),
      { authenticate: () => true, destination, getMailbox: async () => mailbox, send },
    );
    const unavailable = await handleBrainTodayPost(request("POST", payload), {
      authenticate: () => true, destination,
      getMailbox: async () => null,
      send,
    });

    expect(unauthorized.status).toBe(401);
    expect(malformed.status).toBe(400);
    expect(unavailable.status).toBe(503);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("PA Telegram structured send", () => {
  beforeEach(() => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "123456:test-token");
    vi.stubEnv("TELEGRAM_CHAT_ID", "99999");
  });

  it("passes the fixed inline keyboard and keeps the legacy boolean API", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ ok: true, result: { message_id: 901 } }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ ok: true, result: { message_id: 902 } }),
      });
    vi.stubGlobal("fetch", fetchImpl);

    const structured = await sendTelegramMessage("hello", {
      parseMode: null,
      replyMarkup: { inline_keyboard: [[{ text: "仍重要", callback_data: "ob1:a:x" }]] },
    });
    const legacy = await sendTelegram("hello");
    const sent = JSON.parse(fetchImpl.mock.calls[0][1].body);

    expect(structured).toEqual({ ok: true, messageId: "901" });
    expect(legacy).toBe(true);
    expect(sent).not.toHaveProperty("parse_mode");
    expect(sent.reply_markup.inline_keyboard).toHaveLength(1);
  });

  it("contains Telegram transport failures instead of leaking rejected fetches", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network unavailable")));

    await expect(sendTelegramMessage("hello")).resolves.toEqual({
      ok: false,
      retrySafe: false,
    });
    await expect(answerTelegramCallback("callback-1", "done")).resolves.toBe(false);
  });
});

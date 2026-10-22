// Today pushes are per user (second-user Phase 3 P3-e, spec section 6): the producer renders a card for each
// user and delivers it with that user's id; the route sends only to THAT user's verified Telegram binding, the
// Redis keys carry the user, and a callback is accepted only when its sender is that user's binding AND the card
// belongs to that user. Real mailbox over an in-memory Redis, the real route handlers and the real webhook.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

const state = vi.hoisted(() => ({ mailbox: null, bindings: new Map(), rpc: null }));
vi.mock("../app/api/lib/brain-today.js", async (importOriginal) => ({
  ...(await importOriginal()),
  getBrainTodayMailbox: async () => state.mailbox,
}));
vi.mock("../app/api/lib/stt", () => ({ transcribeVoice: vi.fn(), recognizeImage: vi.fn() }));
vi.mock("../app/api/lib/knowledge/supabase.js", () => ({
  getServiceSupabase: () => ({
    rpc: async (name, args) => {
      if (name === "channel_binding_for") {
        const row = state.bindings.get(args.p_user);
        if (row instanceof Error) return { data: null, error: { message: "down" } };
        return { data: row ?? null, error: null };
      }
      return { data: null, error: { message: `unexpected rpc ${name}` } };
    },
  }),
}));

import { createBrainTodayMailbox } from "../app/api/lib/brain-today.js";
import { handleBrainTodayGet, handleBrainTodayPost } from "../app/api/brain-today/route.js";
import { POST as webhook } from "../app/api/webhook/route.js";

class FakeRedis {
  constructor() { this.values = new Map(); this.lists = new Map(); }
  async get(key) { return this.values.get(key) ?? null; }
  async set(key, value, options = {}) { if (options.nx && this.values.has(key)) return null; this.values.set(key, value); return "OK"; }
  async del(key) { this.values.delete(key); this.lists.delete(key); }
  async lpush(key, value) { const list = this.lists.get(key) ?? []; list.unshift(value); this.lists.set(key, list); }
  async ltrim(key, start, end) { this.lists.set(key, (this.lists.get(key) ?? []).slice(start, end + 1)); }
  async lrange(key, start, end) { return (this.lists.get(key) ?? []).slice(start, end < 0 ? undefined : end + 1); }
  async expire() {}
}

const A = "9f250d89-20be-47bc-9e69-2d8e64ee88e9"; // owner
const B = "20000000-0000-4000-8000-000000000002";
const C = "30000000-0000-4000-8000-000000000003";
const TG = { [A]: 111, [B]: 222 };
const CARD_A = "card_" + "a".repeat(32);
const CARD_B = "card_" + "b".repeat(32);
const CARD_SHARED = "card_" + "c".repeat(32);
const LEGACY = "card_" + "d".repeat(32);

const bound = (id) => ({ external_id: String(id), verified_at: "2026-10-11T00:00:00Z", revoked_at: null });
const destination = async (user) => (TG[user] ? { chatId: String(TG[user]), source: "binding" } : null);
const scheduler = { kind: "scheduler", users: [A, B] };
const message = (card, extra = {}, key = `brain-today:2026-10-22:${card}`) => ({
  schema_version: "osborn-brain-telegram-message-v1",
  idempotency_key: key,
  text: "OSBORN BRAIN",
  buttons: [{ label: "仍重要", callback_data: `ob1:a:${card}` }],
  ...extra,
});
const post = (body, auth = scheduler, sent = [], extra = {}) => handleBrainTodayPost(
  new Request("https://pa.test/api/brain-today", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  { authenticate: () => auth, destination, getMailbox: async () => state.mailbox, send: async (text, options) => { sent.push(options.chatId); return { ok: true, messageId: String(900 + sent.length) }; }, ...extra },
);
const get = (user, auth = scheduler) => handleBrainTodayGet(
  new Request(`https://pa.test/api/brain-today${user ? `?user_id=${user}` : ""}`),
  { authenticate: () => auth, getMailbox: async () => state.mailbox },
);
const tap = (sender, card, id, chat = sender) => webhook(new Request("http://localhost/api/webhook", {
  method: "POST",
  headers: { "Content-Type": "application/json", "x-telegram-bot-api-secret-token": "s" },
  body: JSON.stringify({ update_id: 1, callback_query: { id, from: { id: sender, is_bot: false }, chat_instance: "1", data: `ob1:a:${card}`, message: { message_id: 3, date: 1, chat: { id: chat, type: "private" } } } }),
}));

describe("Today push and callbacks are per user", () => {
  beforeEach(() => {
    mockFetch.mockReset();
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ ok: true }), text: async () => "ok" });
    state.mailbox = createBrainTodayMailbox({ redis: new FakeRedis(), now: () => "2026-10-22T01:00:00.000Z" });
    state.bindings = new Map([[A, bound(TG[A])], [B, bound(TG[B])]]);
    vi.stubEnv("OWNER_USER_ID", A);
    vi.stubEnv("TELEGRAM_WEBHOOK_SECRET", "s");
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "123456:ABC");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("A's card goes to A's chat only and B's to B's; a missing or out-of-scope user_id is refused", async () => {
    const sent = [];
    expect((await post(message(CARD_A, { user_id: A }), scheduler, sent)).status).toBe(200);
    expect((await post(message(CARD_B, { user_id: B }), scheduler, sent)).status).toBe(200);
    expect(sent).toEqual(["111", "222"]);
    // The scheduler must name the user, and only users in its tenant_scope.
    const missing = await post(message(CARD_A), scheduler, sent);
    expect([missing.status, (await missing.json()).error]).toEqual([400, "invalid_message"]);
    const outside = await post(message(CARD_A, { user_id: C }, "k-c"), scheduler, sent);
    expect([outside.status, (await outside.json()).error]).toEqual([403, "user_not_in_scope"]);
    expect((await post(message(CARD_A, { user_id: 7 }, "k-n"), scheduler, sent)).status).toBe(400);
    expect((await post(message(CARD_A, { user_id: "x" }, "k-x"), scheduler, sent)).status).toBe(400);
    expect(sent).toEqual(["111", "222"]);
    // A user without a verified binding gets nothing, and nothing is reserved for a later retry.
    const unbound = await post(message(CARD_B, { user_id: B }, "k-u"), scheduler, [], { destination: async () => null });
    expect([unbound.status, (await unbound.json()).error]).toEqual([503, "no_channel_binding"]);
  });

  it("the legacy cron secret stays the owner: no user_id goes to the owner, naming anyone else is refused", async () => {
    const sent = [];
    const cron = { kind: "cron" };
    expect((await post(message(CARD_A), true, sent)).status).toBe(200);
    expect((await post(message(CARD_A, { user_id: A }, "k-a2"), true, sent)).status).toBe(200);
    const forged = await post(message(CARD_B, { user_id: B }, "k-b"), true, sent);
    expect([forged.status, (await forged.json()).error]).toEqual([403, "user_not_in_scope"]);
    expect(sent).toEqual(["111", "111"]);
    expect(cron.kind).toBe("cron");
  });

  it("the same idempotency key and the same card for two users are two deliveries, each owned by its user", async () => {
    const sent = [];
    const key = "brain-today:2026-10-22:shared";
    expect((await (await post(message(CARD_SHARED, { user_id: A }, key), scheduler, sent)).json()).status).toBe("delivered");
    expect((await (await post(message(CARD_SHARED, { user_id: B }, key), scheduler, sent)).json()).status).toBe("delivered");
    expect((await (await post(message(CARD_SHARED, { user_id: B }, key), scheduler, sent)).json()).status).toBe("duplicate");
    expect(sent).toEqual(["111", "222"]);
    expect(await state.mailbox.cardOwnership(A, CARD_SHARED)).toBe("own");
    expect(await state.mailbox.cardOwnership(B, CARD_SHARED)).toBe("own");
  });

  it("each user's tap lands in that user's mailbox; the other user's tap on the card is rejected", async () => {
    await post(message(CARD_A, { user_id: A }));
    await post(message(CARD_B, { user_id: B }));
    // A taps A's card, B taps B's card.
    expect(await (await tap(111, CARD_A, "cbA1")).json()).toEqual({ ok: true, brain_today: "stored" });
    expect(await (await tap(222, CARD_B, "cbB1")).json()).toEqual({ ok: true, brain_today: "stored" });
    // B taps A's card, A taps B's card: a verified sender, but the card is not theirs.
    expect(await (await tap(222, CARD_A, "cbB2")).json()).toEqual({ ok: true, brain_today: "rejected" });
    expect(await (await tap(111, CARD_B, "cbA2")).json()).toEqual({ ok: true, brain_today: "rejected" });
    const receipts = async (user) => (await (await get(user)).json()).receipts.map((r) => [r.receipt_id, r.card_id]);
    expect(await receipts(A)).toEqual([["tgcb_cbA1", CARD_A]]);
    expect(await receipts(B)).toEqual([["tgcb_cbB1", CARD_B]]);
    // The scheduler reads one user at a time inside its scope; the cron secret reads the owner's.
    const outside = await get(C);
    expect(outside.status).toBe(403);
    expect((await get(null)).status).toBe(400);
    const cronGet = await handleBrainTodayGet(new Request("https://pa.test/api/brain-today"), { authenticate: () => true, getMailbox: async () => state.mailbox });
    expect((await cronGet.json()).receipts.map((r) => r.receipt_id)).toEqual(["tgcb_cbA1"]);
  });

  it("a stranger or a rebound sender is ignored silently and stores nothing", async () => {
    await post(message(CARD_B, { user_id: B }));
    // 999 never received a card: not the owner, not bound.
    expect(await (await tap(999, CARD_B, "cbX")).json()).toEqual({ ok: true });
    // 222 is remembered as B's chat, but B's binding has since moved to another Telegram account.
    state.bindings.set(B, bound(555));
    expect(await (await tap(222, CARD_B, "cbY")).json()).toEqual({ ok: true });
    // The binding lookup failing is a retryable 503, not a silent drop.
    state.bindings.set(B, new Error("down"));
    expect((await tap(222, CARD_B, "cbZ")).status).toBe(503);
    state.bindings.set(B, bound(222));
    expect((await (await get(B)).json()).receipts).toEqual([]);
  });

  it("a card sent before the upgrade (no per-user record) can be acknowledged by the owner only", async () => {
    await post(message(CARD_B, { user_id: B }));   // gives B's chat a mailbox mapping
    expect(await (await tap(111, LEGACY, "cbL1")).json()).toEqual({ ok: true, brain_today: "stored" });
    expect(await (await tap(222, LEGACY, "cbL2")).json()).toEqual({ ok: true, brain_today: "rejected" });
    expect((await (await get(A)).json()).receipts.map((r) => r.card_id)).toEqual([LEGACY]);
    expect((await (await get(B)).json()).receipts).toEqual([]);
  });

  it("receipts queued under the pre-upgrade owner-only list are still returned to the owner (and only the owner)", async () => {
    const redis = new FakeRedis();
    await redis.lpush("osborn:brain:today:receipts:v1", JSON.stringify({ receipt_id: "tgcb_old", card_id: LEGACY, action: "a", occurred_at: "2026-10-21T00:00:00.000Z" }));
    state.mailbox = createBrainTodayMailbox({ redis, now: () => "2026-10-22T01:00:00.000Z" });
    expect((await (await get(A)).json()).receipts.map((r) => r.receipt_id)).toEqual(["tgcb_old"]);
    expect((await (await get(B)).json()).receipts).toEqual([]);
  });

  it("the Redis keys name the user (v1:user:card) and a failed ownership record sends nothing", async () => {
    const redis = new FakeRedis();
    state.mailbox = createBrainTodayMailbox({ redis, now: () => "2026-10-22T01:00:00.000Z" });
    await post(message(CARD_A, { user_id: A }));
    expect(redis.values.has(`osborn:brain:today:card:v1:${A}:${CARD_A}`)).toBe(true);
    expect(redis.values.has(`osborn:brain:today:card:v1:${B}:${CARD_A}`)).toBe(false);
    const broken = { ...state.mailbox, recordCards: async () => { throw new Error("redis"); } };
    const sent = [];
    const res = await post(message(CARD_B, { user_id: B }, "k-r"), scheduler, sent, { getMailbox: async () => broken });
    expect([res.status, sent]).toEqual([503, []]);
    // The reservation was released: a retry with a healthy mailbox delivers.
    expect((await post(message(CARD_B, { user_id: B }, "k-r"), scheduler, sent, { getMailbox: async () => ({ ...state.mailbox, reserveDelivery: state.mailbox.reserveDelivery }) })).status).toBe(200);
  });

  it("the default caller resolution: cron secret = owner, a registered scheduler bearer = its tenant scope, anything else 401", async () => {
    vi.stubEnv("CRON_SECRET", "cron-secret-value");
    const token = "t".repeat(43);
    const principalId = "40000000-0000-4000-8000-000000000004";
    const rpcCalls = [];
    const getDb = () => ({ rpc: async (name, args) => { rpcCalls.push([name, args.p_hash?.length]); return { data: args.p_hash ? { ok: true, id: principalId, kind: kindOf.value, tenant_scope: { users: [B] } } : null, error: null }; } });
    const kindOf = { value: "scheduler" };
    const run = (bearer, body) => handleBrainTodayPost(
      new Request("https://pa.test/api/brain-today", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` }, body: JSON.stringify(body) }),
      { destination, getMailbox: async () => state.mailbox, getDb, send: async () => ({ ok: true, messageId: "1" }) },
    );
    expect((await run("cron-secret-value", message(CARD_A))).status).toBe(200);          // owner, legacy shape
    expect((await run(token, message(CARD_B, { user_id: B }))).status).toBe(200);        // scheduler, in scope
    const outside = await run(token, message(CARD_A, { user_id: A }, "k-o"));            // scheduler, A not in its scope
    expect([outside.status, (await outside.json()).error]).toEqual([403, "user_not_in_scope"]);
    kindOf.value = "brain_worker";
    expect((await run(token, message(CARD_B, { user_id: B }, "k-w"))).status).toBe(401); // only schedulers
    expect((await run("short", message(CARD_A, {}, "k-s"))).status).toBe(401);           // malformed token never reaches the database
    expect(rpcCalls.every(([name, len]) => name === "resolve_service_principal" && len === 64)).toBe(true);
  });

  it("a delivery the owner-only mailbox reserved before the upgrade still blocks a duplicate send", async () => {
    const redis = new FakeRedis();
    state.mailbox = createBrainTodayMailbox({ redis, now: () => "2026-10-22T01:00:00.000Z" });
    const { createHash } = await import("node:crypto");
    const key = "brain-today:2026-10-21:legacy";
    const legacyKey = `osborn:brain:today:delivery:v1:${createHash("sha256").update(key).digest("hex")}`;
    // Ambiguous send before the upgrade: pending. Completed delivery before the upgrade: delivered.
    await redis.set(legacyKey, JSON.stringify({ status: "pending" }));
    const sent = [];
    const pending = await post(message(CARD_A, {}, key), true, sent);
    expect([pending.status, (await pending.json()).error]).toEqual([409, "delivery_in_progress"]);
    await redis.set(legacyKey, JSON.stringify({ status: "delivered", message_id: "77" }));
    expect(await (await post(message(CARD_A, {}, key), true, sent)).json()).toEqual({ ok: true, status: "duplicate", message_id: "77" });
    expect(sent).toEqual([]);
    // B has no legacy record: the same key is a fresh delivery for B only.
    expect((await (await post(message(CARD_B, { user_id: B }, key), scheduler, sent)).json()).status).toBe("delivered");
  });
});

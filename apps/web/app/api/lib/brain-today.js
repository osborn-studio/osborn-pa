import { createHash } from "node:crypto";

// Per-user keys (second-user design section 6): every Redis key that carries a card, a delivery or a receipt
// names the user it belongs to, so one user's card can never be delivered to, acknowledged by, or read back for
// another. `v1:${user}:${card}` is the card ownership record; the legacy owner-only keys (no user segment) are
// still read for the owner so cards and receipts in flight at the upgrade are not lost.
const DELIVERY_PREFIX = "osborn:brain:today:delivery:v1:";
const CARD_PREFIX = "osborn:brain:today:card:v1:";
const CARD_SEEN_PREFIX = "osborn:brain:today:cardseen:v1:";
const CHAT_PREFIX = "osborn:brain:today:chat:v1:";
const RECEIPT_LIST_PREFIX = "osborn:brain:today:receipts:v1:";
const LEGACY_RECEIPT_LIST_KEY = "osborn:brain:today:receipts:v1";
const RECEIPT_DEDUP_PREFIX = "osborn:brain:today:receipt:v1:";
const DELIVERY_RESULT_SECONDS = 3 * 24 * 60 * 60;
const DELIVERY_PENDING_SECONDS = DELIVERY_RESULT_SECONDS;
const RECEIPT_SECONDS = 21 * 24 * 60 * 60;
const MAX_RECEIPTS = 500;
const callbackPattern = /^ob1:([oasdu]):(card_[0-9a-f]{32})$/;
const callbackIdPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const idempotencyPattern = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/;
const userPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const cardPattern = /^card_[0-9a-f]{32}$/;
const chatPattern = /^-?\d{1,20}$/;

let cachedRedis;

export function createBrainTodayMailbox({ redis, now = () => new Date().toISOString(), ownerUserId = () => process.env.OWNER_USER_ID }) {
  if (!redis || typeof redis.get !== "function" || typeof redis.set !== "function") {
    throw new Error("brain_today_mailbox_unavailable");
  }
  const isOwnerUser = (user) => {
    const owner = ownerUserId();
    return typeof owner === "string" && owner.trim().toLowerCase() === user;
  };

  return {
    async reserveDelivery(user, idempotencyKey) {
      const key = deliveryKey(validUser(user), idempotencyKey);
      // A delivery reserved or completed by the owner-only mailbox before the upgrade (key without a user segment,
      // 3-day lifetime) still counts: a retry must not send the same message twice.
      if (isOwnerUser(user.trim().toLowerCase())) {
        const legacy = parseDeliveryState(await redis.get(legacyDeliveryKey(idempotencyKey)));
        if (legacy) return existingDelivery(legacy);
      }
      const existing = parseDeliveryState(await redis.get(key));
      if (existing) return existingDelivery(existing);
      const pending = JSON.stringify({ status: "pending" });
      const reserved = await redis.set(key, pending, {
        nx: true,
        ex: DELIVERY_PENDING_SECONDS,
      });
      if (reserved) return { status: "reserved" };
      const raced = parseDeliveryState(await redis.get(key));
      return raced ? existingDelivery(raced) : { status: "in_progress" };
    },

    async completeDelivery(user, idempotencyKey, messageId) {
      const key = deliveryKey(validUser(user), idempotencyKey);
      if (typeof messageId !== "string" || messageId.length < 1 || messageId.length > 64) {
        throw new Error("invalid_brain_today_message_id");
      }
      await redis.set(key, JSON.stringify({ status: "delivered", message_id: messageId }), {
        ex: DELIVERY_RESULT_SECONDS,
      });
    },

    async releaseDelivery(user, idempotencyKey) {
      await redis.del(deliveryKey(validUser(user), idempotencyKey));
    },

    // Called before the message is sent, so a fast callback finds its card. `chatId` is the verified
    // destination of this user: it maps a callback sender back to the user the card was rendered for.
    async recordCards(user, chatId, cardIds) {
      const owner = validUser(user);
      for (const card of cardIds) {
        if (!cardPattern.test(card)) throw new Error("invalid_brain_today_card");
        await redis.set(`${CARD_PREFIX}${owner}:${card}`, "1", { ex: RECEIPT_SECONDS });
        await redis.set(`${CARD_SEEN_PREFIX}${card}`, "1", { ex: RECEIPT_SECONDS });
      }
      // Telegram callback senders are numeric ids; a destination that is not numeric can never be a sender.
      if (typeof chatId === "string" && chatPattern.test(chatId)) {
        await redis.set(`${CHAT_PREFIX}${chatId}`, owner, { ex: RECEIPT_SECONDS });
      }
    },

    // The user a Today card was last delivered to for this Telegram sender (private chat: sender id = chat id), or null.
    async userForSender(senderId) {
      if (typeof senderId !== "string" || !chatPattern.test(senderId)) return null;
      const value = await redis.get(`${CHAT_PREFIX}${senderId}`);
      return typeof value === "string" && userPattern.test(value) ? value : null;
    },

    // 'own' = rendered for this user; 'foreign' = rendered for someone else; 'unknown' = never seen by the
    // per-user mailbox (a card delivered before the upgrade: only the owner may acknowledge those).
    async cardOwnership(user, card) {
      const owner = validUser(user);
      if (!cardPattern.test(card)) return "foreign";
      if ((await redis.get(`${CARD_PREFIX}${owner}:${card}`)) != null) return "own";
      if ((await redis.get(`${CARD_SEEN_PREFIX}${card}`)) != null) return "foreign";
      return isOwnerUser(owner) ? "unknown" : "foreign";
    },

    async enqueueReceipt(parsed, user) {
      const owner = validUser(user);
      const occurredAt = now();
      if (!Number.isFinite(Date.parse(occurredAt))) throw new Error("invalid_brain_today_clock");
      const receipt = { ...parsed, occurred_at: new Date(occurredAt).toISOString() };
      const dedupKey = `${RECEIPT_DEDUP_PREFIX}${owner}:${receipt.receipt_id}`;
      const reserved = await redis.set(dedupKey, "1", { nx: true, ex: RECEIPT_SECONDS });
      if (!reserved) return { status: "duplicate", receipt };
      const listKey = `${RECEIPT_LIST_PREFIX}${owner}`;
      try {
        await redis.lpush(listKey, JSON.stringify(receipt));
        await redis.ltrim(listKey, 0, MAX_RECEIPTS - 1);
        await redis.expire(listKey, RECEIPT_SECONDS);
      } catch (error) {
        await redis.del(dedupKey).catch(() => undefined);
        throw error;
      }
      return { status: "stored", receipt };
    },

    async listReceipts(user) {
      const owner = validUser(user);
      const raw = await redis.lrange(`${RECEIPT_LIST_PREFIX}${owner}`, 0, MAX_RECEIPTS - 1);
      // Receipts queued before the upgrade sit in the owner-only list.
      const legacy = isOwnerUser(owner) ? await redis.lrange(LEGACY_RECEIPT_LIST_KEY, 0, MAX_RECEIPTS - 1) : [];
      const seen = new Set();
      const receipts = [];
      for (const item of [...raw, ...legacy]) {
        const receipt = parseStoredReceipt(item);
        if (seen.has(receipt.receipt_id)) continue;
        seen.add(receipt.receipt_id);
        receipts.push(receipt);
      }
      return receipts.sort((left, right) =>
        `${left.occurred_at}\u0000${left.receipt_id}`.localeCompare(
          `${right.occurred_at}\u0000${right.receipt_id}`,
        ),
      );
    },
  };
}

export async function getBrainTodayMailbox() {
  const redis = await getRedis();
  return redis ? createBrainTodayMailbox({ redis }) : null;
}

const senderIdPattern = /^-?\d{1,20}$/;

/** The Telegram sender of a callback (`callback_query.from.id`), or null for anonymous/bot/missing. */
export function callbackSenderId(query) {
  const from = query?.from;
  if (!from || from.is_bot === true) return null;
  if (typeof from.id !== "number" && typeof from.id !== "string") return null;
  return senderIdPattern.test(String(from.id)) ? String(from.id) : null;
}

// A receipt is only parsed for a callback with an identifiable sender (design §3.4: callbacks are
// authorized by `from.id`, never by the chat they arrived in). The caller still checks that sender.
export function parseBrainTodayCallback(query) {
  if (!query || typeof query.id !== "string" || !callbackIdPattern.test(query.id)) {
    throw new Error("invalid_brain_today_callback");
  }
  const sender_id = callbackSenderId(query);
  if (!sender_id) throw new Error("invalid_brain_today_callback");
  const match = typeof query.data === "string" ? callbackPattern.exec(query.data) : null;
  if (!match) throw new Error("invalid_brain_today_callback");
  return {
    receipt_id: `tgcb_${query.id}`,
    card_id: match[2],
    action: match[1],
  };
}

export function isBrainTodayCallback(query) {
  return typeof query?.data === "string" && query.data.startsWith("ob1:");
}

async function getRedis() {
  if (cachedRedis !== undefined) return cachedRedis;
  if (process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN) {
    try {
      const { kv } = await import("@vercel/kv");
      cachedRedis = kv;
      return cachedRedis;
    } catch {}
  }
  if (process.env.REDIS_URL) {
    try {
      const { default: Redis } = await import("ioredis");
      const client = new Redis(process.env.REDIS_URL, {
        lazyConnect: true,
        maxRetriesPerRequest: 2,
      });
      await client.connect();
      cachedRedis = client;
      return cachedRedis;
    } catch {}
  }
  cachedRedis = null;
  return null;
}

function parseStoredReceipt(value) {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  if (
    !parsed ||
    typeof parsed !== "object" ||
    !callbackIdPattern.test(parsed.receipt_id?.slice(5) || "") ||
    !/^card_[0-9a-f]{32}$/.test(parsed.card_id || "") ||
    !["o", "a", "s", "d", "u"].includes(parsed.action) ||
    !Number.isFinite(Date.parse(parsed.occurred_at))
  ) {
    throw new Error("invalid_brain_today_receipt");
  }
  return {
    receipt_id: parsed.receipt_id,
    card_id: parsed.card_id,
    action: parsed.action,
    occurred_at: new Date(parsed.occurred_at).toISOString(),
  };
}

function parseDeliveryState(value) {
  if (value === null || value === undefined) return null;
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  if (parsed?.status === "pending") return { status: "pending" };
  if (
    parsed?.status === "delivered" &&
    typeof parsed.message_id === "string" &&
    parsed.message_id.length > 0
  ) {
    return { status: "delivered", message_id: parsed.message_id };
  }
  throw new Error("invalid_brain_today_delivery_state");
}

function existingDelivery(existing) {
  return existing.status === "delivered"
    ? { status: "duplicate", messageId: existing.message_id }
    : { status: "in_progress" };
}

function deliveryKey(user, idempotencyKey) {
  validateIdempotencyKey(idempotencyKey);
  return `${DELIVERY_PREFIX}${user}:${createHash("sha256").update(idempotencyKey).digest("hex")}`;
}

function legacyDeliveryKey(idempotencyKey) {
  validateIdempotencyKey(idempotencyKey);
  return `${DELIVERY_PREFIX}${createHash("sha256").update(idempotencyKey).digest("hex")}`;
}

function validUser(user) {
  const canonical = typeof user === "string" ? user.trim().toLowerCase() : "";
  if (!userPattern.test(canonical)) throw new Error("invalid_brain_today_user");
  return canonical;
}

function validateIdempotencyKey(value) {
  if (typeof value !== "string" || !idempotencyPattern.test(value)) {
    throw new Error("invalid_brain_today_idempotency_key");
  }
}

import { createHash } from "node:crypto";

const DELIVERY_PREFIX = "osborn:brain:today:delivery:v1:";
const RECEIPT_LIST_KEY = "osborn:brain:today:receipts:v1";
const RECEIPT_DEDUP_PREFIX = "osborn:brain:today:receipt:v1:";
const DELIVERY_RESULT_SECONDS = 3 * 24 * 60 * 60;
const DELIVERY_PENDING_SECONDS = DELIVERY_RESULT_SECONDS;
const RECEIPT_SECONDS = 21 * 24 * 60 * 60;
const MAX_RECEIPTS = 500;
const callbackPattern = /^ob1:([oasdu]):(card_[0-9a-f]{32})$/;
const callbackIdPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const idempotencyPattern = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/;

let cachedRedis;

export function createBrainTodayMailbox({ redis, now = () => new Date().toISOString() }) {
  if (!redis || typeof redis.get !== "function" || typeof redis.set !== "function") {
    throw new Error("brain_today_mailbox_unavailable");
  }

  return {
    async reserveDelivery(idempotencyKey) {
      validateIdempotencyKey(idempotencyKey);
      const key = deliveryKey(idempotencyKey);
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

    async completeDelivery(idempotencyKey, messageId) {
      validateIdempotencyKey(idempotencyKey);
      if (typeof messageId !== "string" || messageId.length < 1 || messageId.length > 64) {
        throw new Error("invalid_brain_today_message_id");
      }
      await redis.set(
        deliveryKey(idempotencyKey),
        JSON.stringify({ status: "delivered", message_id: messageId }),
        { ex: DELIVERY_RESULT_SECONDS },
      );
    },

    async releaseDelivery(idempotencyKey) {
      validateIdempotencyKey(idempotencyKey);
      await redis.del(deliveryKey(idempotencyKey));
    },

    async enqueueReceipt(parsed) {
      const occurredAt = now();
      if (!Number.isFinite(Date.parse(occurredAt))) throw new Error("invalid_brain_today_clock");
      const receipt = { ...parsed, occurred_at: new Date(occurredAt).toISOString() };
      const dedupKey = `${RECEIPT_DEDUP_PREFIX}${receipt.receipt_id}`;
      const reserved = await redis.set(dedupKey, "1", { nx: true, ex: RECEIPT_SECONDS });
      if (!reserved) return { status: "duplicate", receipt };
      try {
        await redis.lpush(RECEIPT_LIST_KEY, JSON.stringify(receipt));
        await redis.ltrim(RECEIPT_LIST_KEY, 0, MAX_RECEIPTS - 1);
        await redis.expire(RECEIPT_LIST_KEY, RECEIPT_SECONDS);
      } catch (error) {
        await redis.del(dedupKey).catch(() => undefined);
        throw error;
      }
      return { status: "stored", receipt };
    },

    async listReceipts() {
      const raw = await redis.lrange(RECEIPT_LIST_KEY, 0, MAX_RECEIPTS - 1);
      return raw.map(parseStoredReceipt).sort((left, right) =>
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

function deliveryKey(idempotencyKey) {
  return `${DELIVERY_PREFIX}${createHash("sha256").update(idempotencyKey).digest("hex")}`;
}

function validateIdempotencyKey(value) {
  if (typeof value !== "string" || !idempotencyPattern.test(value)) {
    throw new Error("invalid_brain_today_idempotency_key");
  }
}

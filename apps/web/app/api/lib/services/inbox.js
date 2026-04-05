import { Client } from "@notionhq/client";

const INBOX_KEY = "humaner:inbox";

async function getRedis() {
  if (process.env.REDIS_URL) {
    try {
      const { default: Redis } = await import("ioredis");
      const client = new Redis(process.env.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 2 });
      await client.connect();
      return {
        lpush: (k, v) => client.lpush(k, v),
        ltrim: (k, s, e) => client.ltrim(k, s, e),
        lrange: (k, s, e) => client.lrange(k, s, e),
        del: (k) => client.del(k),
      };
    } catch {}
  }
  if (process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN) {
    try {
      const { kv } = await import("@vercel/kv");
      return kv;
    } catch {}
  }
  return null;
}

export async function processInboxGoal(payload) {
  const { text, column, source, senderDate, senderTz } = payload;
  const notionToken = process.env.NOTION_TOKEN;
  const notionDbId = process.env.NOTION_GOALS_DATABASE_ID;

  if (notionToken && notionDbId) {
    try {
      const notion = new Client({ auth: notionToken });
      const page = await notion.pages.create({
        parent: { database_id: notionDbId },
        properties: {
          Name: { title: [{ text: { content: text } }] },
          Column: { select: { name: column } },
          Done: { checkbox: false },
          Source: { select: { name: source } },
        },
      });
      return { result: { ok: true, item: { id: page.id, text, column, source } } };
    } catch (err) {
      console.error("[inbox] Notion write failed, falling back to Redis:", err.message);
    }
  }

  const redis = await getRedis();
  if (!redis) {
    return { error: "Both Notion and Redis unavailable", statusCode: 503 };
  }

  const item = {
    id: `oc_${Date.now()}`,
    text,
    column,
    senderDate: senderDate || new Date().toISOString().slice(0, 10),
    senderTz: senderTz || "UTC",
    source,
    createdAt: new Date().toISOString(),
  };
  await redis.lpush(INBOX_KEY, JSON.stringify(item));
  await redis.ltrim(INBOX_KEY, 0, 49);
  return { result: { ok: true, item } };
}

export async function pullInboxItems() {
  const redis = await getRedis();
  if (!redis) return { items: [] };
  const raw = await redis.lrange(INBOX_KEY, 0, -1);
  if (raw.length > 0) await redis.del(INBOX_KEY);
  return { items: raw.map((r) => typeof r === "string" ? JSON.parse(r) : r) };
}

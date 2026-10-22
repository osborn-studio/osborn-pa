import { NextResponse } from "next/server";
import { getBrainTodayMailbox } from "../lib/brain-today.js";
import { cronAuth } from "../lib/notion.js";
import { sendTelegramMessage } from "../lib/telegram.js";
import { telegramDestination } from "../lib/channel-binding.js";
import { resolveServicePrincipal } from "../lib/auth/api-token.js";

const idempotencyPattern = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/;
const callbackPattern = /^ob1:[oasdu]:card_[0-9a-f]{32}$/;
const userPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Who is calling (second-user design section 6): a `scheduler` service principal acting for the users in its
// tenant_scope (the multi-tenant producer: every message names its user_id), or the legacy shared cron secret,
// which stays the OWNER only (a message without user_id goes to the owner; naming anyone else is refused).
async function resolveCaller(request, overrides) {
  if (overrides.authenticate) {
    const result = await overrides.authenticate(request);
    if (result === true) return { kind: "cron" };
    if (result && result.kind === "scheduler" && Array.isArray(result.users)) return result;
    return null;
  }
  if (cronAuth(request)) return { kind: "cron" };
  const header = request.headers.get("authorization") || "";
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  if (!match) return null;
  try {
    const db = overrides.getDb ? overrides.getDb() : (await import("../lib/knowledge/supabase.js")).getServiceSupabase();
    const principal = await resolveServicePrincipal(db, match[1]);
    if (!principal.ok || principal.kind !== "scheduler") return null;
    const users = principal.tenantScope?.users;
    if (!Array.isArray(users)) return null;
    return { kind: "scheduler", id: principal.id, users: users.filter((u) => typeof u === "string" && userPattern.test(u)).map((u) => u.toLowerCase()) };
  } catch {
    return null;
  }
}

// The tenant a request acts on. null → refused (`forbidden` is the body's error).
function targetUser(caller, requested) {
  const wanted = typeof requested === "string" ? requested.trim().toLowerCase() : null;
  if (wanted !== null && !userPattern.test(wanted)) return { error: "invalid_message", status: 400 };
  if (caller.kind === "scheduler") {
    if (wanted === null) return { error: "invalid_message", status: 400 };
    return caller.users.includes(wanted) ? { user: wanted } : { error: "user_not_in_scope", status: 403 };
  }
  const owner = typeof process.env.OWNER_USER_ID === "string" ? process.env.OWNER_USER_ID.trim().toLowerCase() : "";
  if (wanted !== null && wanted !== owner) return { error: "user_not_in_scope", status: 403 };
  return { user: wanted ?? owner };
}

export async function handleBrainTodayPost(request, overrides = {}) {
  const caller = await resolveCaller(request, overrides);
  if (!caller) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }
  if (!isValidMessage(body)) {
    return NextResponse.json({ error: "invalid_message" }, { status: 400 });
  }
  const target = targetUser(caller, body.user_id);
  if (target.error) return NextResponse.json({ error: target.error }, { status: target.status });
  const user = target.user;
  // A Today card goes to THAT user's verified Telegram binding only (design section 3.4): the same destination the
  // webhook's callback gate accepts. The owner keeps the env fallback while never bound; un-verified or revoked
  // (or no binding at all for anyone else) → nothing is sent and nothing is reserved, so a later retry can deliver.
  const destinationOf = overrides.destination || ((id) => telegramDestination(id, process.env));
  let destination;
  try {
    destination = await destinationOf(user);
  } catch {
    return NextResponse.json({ error: "binding_unavailable" }, { status: 503 });
  }
  if (!destination?.chatId) {
    return NextResponse.json({ error: "no_channel_binding" }, { status: 503 });
  }
  const getMailbox = overrides.getMailbox || getBrainTodayMailbox;
  const mailbox = await getMailbox();
  if (!mailbox) {
    return NextResponse.json({ error: "mailbox_unavailable" }, { status: 503 });
  }
  const reservation = await mailbox.reserveDelivery(user, body.idempotency_key);
  if (reservation.status === "duplicate") {
    return NextResponse.json({
      ok: true,
      status: "duplicate",
      message_id: reservation.messageId,
    });
  }
  if (reservation.status !== "reserved") {
    return NextResponse.json({ error: "delivery_in_progress" }, { status: 409 });
  }
  const release = () => mailbox.releaseDelivery(user, body.idempotency_key).catch(() => undefined);
  // Ownership of every card is recorded before the send, so the first tap already finds it.
  try {
    await mailbox.recordCards(
      user,
      String(destination.chatId),
      body.buttons.map((button) => button.callback_data.split(":")[2]),
    );
  } catch {
    await release();
    return NextResponse.json({ error: "mailbox_unavailable" }, { status: 503 });
  }
  const send = overrides.send || sendTelegramMessage;
  let result;
  try {
    result = await send(body.text, {
      chatId: destination.chatId,
      parseMode: null,
      requireMessageId: true,
      replyMarkup: {
        inline_keyboard: [
          body.buttons.map((button) => ({
            text: button.label,
            callback_data: button.callback_data,
          })),
        ],
      },
    });
  } catch {
    result = { ok: false, retrySafe: false };
  }
  if (!result.ok || !result.messageId) {
    if (result.retrySafe === true) {
      await release();
      return NextResponse.json({ error: "telegram_unavailable" }, { status: 503 });
    }
    return NextResponse.json({ error: "delivery_state_unavailable" }, { status: 503 });
  }
  try {
    await mailbox.completeDelivery(user, body.idempotency_key, result.messageId);
  } catch {
    return NextResponse.json({ error: "delivery_state_unavailable" }, { status: 503 });
  }
  return NextResponse.json({ ok: true, status: "delivered", message_id: result.messageId });
}

export async function handleBrainTodayGet(request, overrides = {}) {
  const caller = await resolveCaller(request, overrides);
  if (!caller) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  // A scheduler reads one user's receipts (`?user_id=`, inside its scope); the cron secret reads the owner's.
  const requested = new URL(request.url).searchParams.get("user_id");
  const target = targetUser(caller, requested);
  if (target.error) return NextResponse.json({ error: target.error }, { status: target.status });
  const getMailbox = overrides.getMailbox || getBrainTodayMailbox;
  const mailbox = await getMailbox();
  if (!mailbox) {
    return NextResponse.json({ error: "mailbox_unavailable" }, { status: 503 });
  }
  return NextResponse.json({ ok: true, receipts: await mailbox.listReceipts(target.user) });
}

export async function POST(request) {
  return handleBrainTodayPost(request);
}

export async function GET(request) {
  return handleBrainTodayGet(request);
}

function isValidMessage(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value).sort().join(",");
  if (keys !== "buttons,idempotency_key,schema_version,text" && keys !== "buttons,idempotency_key,schema_version,text,user_id") {
    return false;
  }
  if ("user_id" in value && typeof value.user_id !== "string") return false;
  if (
    value.schema_version !== "osborn-brain-telegram-message-v1" ||
    !idempotencyPattern.test(value.idempotency_key || "") ||
    typeof value.text !== "string" ||
    value.text.length < 1 ||
    value.text.length > 3500 ||
    value.text.includes("\u0000") ||
    !Array.isArray(value.buttons) ||
    value.buttons.length < 1 ||
    value.buttons.length > 5
  ) {
    return false;
  }
  return value.buttons.every(
    (button) =>
      button &&
      typeof button === "object" &&
      !Array.isArray(button) &&
      Object.keys(button).sort().join(",") === "callback_data,label" &&
      typeof button.label === "string" &&
      button.label.trim() === button.label &&
      button.label.length >= 1 &&
      button.label.length <= 20 &&
      callbackPattern.test(button.callback_data || ""),
  );
}

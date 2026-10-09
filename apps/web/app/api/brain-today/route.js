import { NextResponse } from "next/server";
import { getBrainTodayMailbox } from "../lib/brain-today.js";
import { cronAuth } from "../lib/notion.js";
import { sendTelegramMessage } from "../lib/telegram.js";
import { telegramDestination } from "../lib/channel-binding.js";

const idempotencyPattern = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/;
const callbackPattern = /^ob1:[oasdu]:card_[0-9a-f]{32}$/;

export async function handleBrainTodayPost(request, overrides = {}) {
  const authenticate = overrides.authenticate || cronAuth;
  if (!(await authenticate(request))) {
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
  // Today cards go to the owner's verified Telegram binding (second-user design §3.4): the same
  // destination the webhook's callback gate accepts. Owner-only env fallback while never bound;
  // un-verified or revoked → nothing is sent and nothing is reserved, so a later retry can deliver.
  const destinationOf = overrides.destination || (() => telegramDestination(process.env.OWNER_USER_ID, process.env));
  let destination;
  try {
    destination = await destinationOf();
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
  const reservation = await mailbox.reserveDelivery(body.idempotency_key);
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
      await mailbox.releaseDelivery(body.idempotency_key).catch(() => undefined);
      return NextResponse.json({ error: "telegram_unavailable" }, { status: 503 });
    }
    return NextResponse.json({ error: "delivery_state_unavailable" }, { status: 503 });
  }
  try {
    await mailbox.completeDelivery(body.idempotency_key, result.messageId);
  } catch {
    return NextResponse.json({ error: "delivery_state_unavailable" }, { status: 503 });
  }
  return NextResponse.json({ ok: true, status: "delivered", message_id: result.messageId });
}

export async function handleBrainTodayGet(request, overrides = {}) {
  const authenticate = overrides.authenticate || cronAuth;
  if (!(await authenticate(request))) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const getMailbox = overrides.getMailbox || getBrainTodayMailbox;
  const mailbox = await getMailbox();
  if (!mailbox) {
    return NextResponse.json({ error: "mailbox_unavailable" }, { status: 503 });
  }
  return NextResponse.json({ ok: true, receipts: await mailbox.listReceipts() });
}

export async function POST(request) {
  return handleBrainTodayPost(request);
}

export async function GET(request) {
  return handleBrainTodayGet(request);
}

function isValidMessage(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  if (Object.keys(value).sort().join(",") !== "buttons,idempotency_key,schema_version,text") {
    return false;
  }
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

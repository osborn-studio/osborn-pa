// app/api/calendar-feed-urls/route.js — subscription URLs for the ICS feed.
//
// The calendar feed uses its own dedicated revocable credential
// (CALENDAR_FEED_TOKEN). The authenticated Settings surface fetches the
// ready-made URLs from here instead of embedding any credential in the
// browser bundle — rotating the feed token immediately rotates what this
// endpoint hands out.

import { NextResponse } from "next/server";
import { ownerAdmin } from "../lib/auth/integration-auth.js";

const FEED_KEYS = ["all", "work", "family", "event"];

export async function GET(request) {
  const gate = await ownerAdmin(request);
  if (!gate.ok) {
    return NextResponse.json({ error: gate.error }, { status: gate.status });
  }
  const feedToken = process.env.CALENDAR_FEED_TOKEN;
  if (!feedToken) {
    return NextResponse.json(
      { error: "calendar_feed_not_configured" },
      { status: 503 },
    );
  }
  const origin = process.env.APP_URL?.replace(/\/$/, "") || new URL(request.url).origin;
  const feeds = {};
  for (const key of FEED_KEYS) {
    const catPart = key === "all" ? "" : `&category=${key}`;
    feeds[key] = `${origin}/api/calendar.ics?token=${encodeURIComponent(feedToken)}${catPart}`;
  }
  return NextResponse.json({ feeds });
}

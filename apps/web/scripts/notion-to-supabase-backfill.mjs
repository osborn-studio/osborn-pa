#!/usr/bin/env node
// scripts/notion-to-supabase-backfill.mjs
// Phase C — copy Notion Goals + Schedule rows into the Supabase canonical
// tables created by scripts/migrations/0009-local-first-canonical.sql.
//
// Idempotent: matches existing rows by `notion_page_id`, upserts on
// conflict. Safe to re-run any number of times — it converges Supabase
// to whatever Notion currently looks like.
//
// Prerequisites:
//   1. apps/web/scripts/migrations/0009-local-first-canonical.sql has been
//      applied via Supabase Dashboard → SQL Editor.
//   2. apps/web/.env.local exists with NOTION_TOKEN, NOTION_GOALS_DATABASE_ID,
//      NOTION_SCHEDULE_DATABASE_ID (run `vercel env pull .env.local
//      --environment=production` first).
//   3. SUPABASE_SERVICE_ROLE_KEY is set in env. The new tables sit behind RLS
//      by default, and the anon key cannot upsert. Get the service role key
//      from Supabase Dashboard → Settings → API → service_role secret. Set
//      it inline for one run:
//        SUPABASE_SERVICE_ROLE_KEY=<key> node scripts/notion-to-supabase-backfill.mjs
//      Do NOT commit the service role key to .env.local or git.
//
// Usage:
//   cd apps/web
//   node scripts/notion-to-supabase-backfill.mjs --dry-run    # preview only
//   node scripts/notion-to-supabase-backfill.mjs              # actually upsert
//   node scripts/notion-to-supabase-backfill.mjs --only=goals
//   node scripts/notion-to-supabase-backfill.mjs --only=schedule
//
// What it does NOT do:
//   - Does not delete Supabase rows that no longer exist in Notion. Phase C
//     considers Notion the source of truth at backfill time, not after.
//     Future Notion-mirror writes propagate creates only.
//   - Does not flip LOCAL_FIRST_CANONICAL=enabled. That's a manual step
//     after you eyeball the row counts.

import { createClient } from "@supabase/supabase-js";
import { existsSync, readFileSync } from "node:fs";
import dns from "node:dns";
import { DEFAULT_TIMEZONE, composeISO } from "../lib/i18n/timezone.js";

dns.setDefaultResultOrder("ipv4first");

function loadEnv() {
  const envPath = new URL("../.env.local", import.meta.url).pathname;
  if (existsSync(envPath)) {
    for (const line of readFileSync(envPath, "utf-8").split("\n")) {
      const m = line.match(/^([A-Z_]+)=(.+)$/);
      if (m && !process.env[m[1]]) {
        process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
      }
    }
  }
}

function arg(name, fallback) {
  const found = process.argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!found) return fallback;
  if (found === `--${name}`) return true;
  return found.split("=")[1];
}

loadEnv();

const DRY_RUN = arg("dry-run", false) === true;
const ONLY = arg("only", null);

const {
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY,
  SUPABASE_ANON_KEY,
  NOTION_TOKEN,
  NOTION_GOALS_DATABASE_ID,
  NOTION_SCHEDULE_DATABASE_ID,
  OWNER_USER_ID,
} = process.env;

// Every row states its owner explicitly (second-user design §3.1, P0-a3): the goals and
// calendar_events user_id column defaults are being observed and then dropped, so a backfill
// that omitted user_id would start failing once P0-h lands. Mirrored Notion data belongs to the owner.
if (!OWNER_USER_ID || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(OWNER_USER_ID)) {
  console.error("✗ OWNER_USER_ID (uuid) is required: backfilled goals/calendar_events rows are stamped with it explicitly.");
  process.exit(2);
}

if (!SUPABASE_URL) {
  console.error("✗ SUPABASE_URL is required (run `vercel env pull .env.local`).");
  process.exit(2);
}

const supabaseKey = SUPABASE_SERVICE_ROLE_KEY || SUPABASE_ANON_KEY;
if (!supabaseKey) {
  console.error("✗ SUPABASE_SERVICE_ROLE_KEY is required for backfill. The new tables sit behind RLS; the anon key cannot insert.");
  console.error("  Get it from Supabase Dashboard → Settings → API → service_role secret.");
  console.error("  Then re-run: SUPABASE_SERVICE_ROLE_KEY=<key> node scripts/notion-to-supabase-backfill.mjs [--dry-run]");
  process.exit(2);
}
if (!SUPABASE_SERVICE_ROLE_KEY && !DRY_RUN) {
  console.error("✗ SUPABASE_ANON_KEY only allows reads bounded by RLS — backfill writes will fail.");
  console.error("  Either re-run with SUPABASE_SERVICE_ROLE_KEY set, or with --dry-run for a preview.");
  process.exit(2);
}

if (!NOTION_TOKEN || !NOTION_GOALS_DATABASE_ID || !NOTION_SCHEDULE_DATABASE_ID) {
  console.error("✗ NOTION_TOKEN, NOTION_GOALS_DATABASE_ID, NOTION_SCHEDULE_DATABASE_ID are required.");
  process.exit(2);
}

const sb = createClient(SUPABASE_URL, supabaseKey, {
  auth: { persistSession: false },
});

// ── Notion REST helpers ─────────────────────────────────────────────────────

async function notionPaged(databaseId) {
  const all = [];
  let cursor = undefined;
  for (let page = 0; page < 100; page += 1) {
    const body = { page_size: 100 };
    if (cursor) body.start_cursor = cursor;
    const res = await fetch(`https://api.notion.com/v1/databases/${databaseId}/query`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${NOTION_TOKEN}`,
        "Notion-Version": "2022-06-28",
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`Notion query failed (${res.status}): ${txt}`);
    }
    const json = await res.json();
    all.push(...(json.results || []));
    if (!json.has_more) break;
    cursor = json.next_cursor;
  }
  return all;
}

function plainText(rich) {
  if (!Array.isArray(rich)) return "";
  return rich.map((r) => r.plain_text || "").join("");
}

function selectName(prop) {
  return prop?.select?.name ?? null;
}

function dateValue(prop) {
  return prop?.date?.start ?? null;
}

function checkboxValue(prop) {
  return !!prop?.checkbox;
}

// ── Goal mapping ────────────────────────────────────────────────────────────

function mapGoalRow(page) {
  const props = page.properties || {};
  return {
    title: plainText(props.Name?.title) || "(untitled)",
    column_name: selectName(props.Column),
    status: selectName(props.Status) || "todo",
    done: checkboxValue(props.Done),
    done_at: dateValue(props.DoneAt),
    archived: checkboxValue(props.Archived),
    archived_at: dateValue(props.ArchivedAt),
    notes: plainText(props.Note?.rich_text),
    source_channel: selectName(props.Source) || "manual",
    notion_page_id: page.id,
    user_id: OWNER_USER_ID,
    created_at: page.created_time,
    updated_at: page.last_edited_time,
  };
}

async function backfillGoals() {
  console.log("→ Fetching goals from Notion…");
  const pages = await notionPaged(NOTION_GOALS_DATABASE_ID);
  console.log(`  ${pages.length} pages`);
  const rows = pages.map(mapGoalRow);

  if (DRY_RUN) {
    console.log("  [dry-run] would upsert", rows.length, "rows into goals");
    console.log("  sample:", rows[0] ? JSON.stringify(rows[0], null, 2).slice(0, 400) : "(no rows)");
    return { written: 0, total: rows.length };
  }

  // Upsert in batches; ON CONFLICT (notion_page_id) merges fields.
  let written = 0;
  const batchSize = 50;
  for (let i = 0; i < rows.length; i += batchSize) {
    const slice = rows.slice(i, i + batchSize);
    const { error } = await sb.from("goals").upsert(slice, {
      onConflict: "notion_page_id",
      ignoreDuplicates: false,
    });
    if (error) {
      console.error(`  ✗ batch ${i / batchSize} failed:`, error.message);
      throw error;
    }
    written += slice.length;
  }
  console.log(`  ✓ upserted ${written}/${rows.length} goal rows`);
  return { written, total: rows.length };
}

// ── Schedule mapping ────────────────────────────────────────────────────────

function composeIso(date, clockTime) {
  return composeISO(date, clockTime, DEFAULT_TIMEZONE);
}

function mapScheduleRow(page) {
  const props = page.properties || {};
  // Schedule schema in Notion: Title(title), Date(date with start),
  // TimeStart(rich_text "HH:MM"), TimeEnd(rich_text "HH:MM"),
  // Category(select), Done(checkbox), Notes(rich_text).
  const date = dateValue(props.Date);
  const timeStart = plainText(props.TimeStart?.rich_text) || null;
  const timeEnd = plainText(props.TimeEnd?.rich_text) || null;
  return {
    title: plainText(props.Title?.title) || plainText(props.Name?.title) || "(untitled)",
    date,
    start_at: composeIso(date, timeStart),
    end_at: composeIso(date, timeEnd),
    timezone: DEFAULT_TIMEZONE,
    category: selectName(props.Category),
    done: checkboxValue(props.Done),
    notes: plainText(props.Notes?.rich_text),
    status: checkboxValue(props.Done) ? "done" : "scheduled",
    notion_page_id: page.id,
    user_id: OWNER_USER_ID,
    created_at: page.created_time,
    updated_at: page.last_edited_time,
  };
}

async function backfillSchedule() {
  console.log("→ Fetching schedule events from Notion…");
  const pages = await notionPaged(NOTION_SCHEDULE_DATABASE_ID);
  console.log(`  ${pages.length} pages`);
  const rows = pages.map(mapScheduleRow);

  if (DRY_RUN) {
    console.log("  [dry-run] would upsert", rows.length, "rows into calendar_events");
    console.log("  sample:", rows[0] ? JSON.stringify(rows[0], null, 2).slice(0, 400) : "(no rows)");
    return { written: 0, total: rows.length };
  }

  let written = 0;
  const batchSize = 50;
  for (let i = 0; i < rows.length; i += batchSize) {
    const slice = rows.slice(i, i + batchSize);
    const { error } = await sb.from("calendar_events").upsert(slice, {
      onConflict: "notion_page_id",
      ignoreDuplicates: false,
    });
    if (error) {
      console.error(`  ✗ batch ${i / batchSize} failed:`, error.message);
      throw error;
    }
    written += slice.length;
  }
  console.log(`  ✓ upserted ${written}/${rows.length} calendar_event rows`);
  return { written, total: rows.length };
}

// ── Main ────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`Notion → Supabase backfill ${DRY_RUN ? "(dry-run)" : ""}`);
  console.log(`Supabase: ${SUPABASE_URL}`);

  // Sanity: probe goals table existence so we fail fast with a friendly
  // message if the migration hasn't been applied yet. Differentiate between:
  //   - 404 / "does not exist"   → migration not applied
  //   - 401 / RLS denial         → wrong key (still worth telling the user)
  //   - any other error          → surface as-is
  if (!DRY_RUN) {
    const probe = await sb.from("goals").select("id", { count: "exact", head: true }).limit(1);
    if (probe.error) {
      const msg = probe.error.message || `(empty error, status ${probe.status || "?"})`;
      if (/does not exist|relation .* does not exist/i.test(msg)) {
        console.error("✗ goals table not found. Run scripts/migrations/0009-local-first-canonical.sql in Supabase Dashboard first.");
        process.exit(3);
      }
      if (probe.status === 401 || /unauthorized|jwt|permission/i.test(msg)) {
        console.error("✗ Supabase rejected the credential (status 401). Use SUPABASE_SERVICE_ROLE_KEY for backfill, not the anon key.");
        process.exit(3);
      }
      console.error("✗ unexpected probe error:", msg);
      process.exit(3);
    }
  }

  const summary = {};
  if (!ONLY || ONLY === "goals") summary.goals = await backfillGoals();
  if (!ONLY || ONLY === "schedule") summary.schedule = await backfillSchedule();

  console.log("\nSummary:");
  console.log(JSON.stringify(summary, null, 2));
  console.log(DRY_RUN
    ? "\nDry-run complete. Re-run without --dry-run to apply."
    : "\nNext step: in Vercel, set LOCAL_FIRST_CANONICAL=enabled and redeploy.");
}

main().catch((e) => {
  console.error("✗", e.message);
  process.exit(1);
});

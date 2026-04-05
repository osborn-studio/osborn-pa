// app/api/obsidian-write/route.js
// Obsidian vault file writer — called by TideBot (remote) to write local files
//
// POST /api/obsidian-write  (Authorization: Bearer <INBOX_TOKEN>)
//   body: { path, content, mode }
//     path:    relative to vault root, e.g. "01-daily/2026-03-28.md"
//     content: string to write
//     mode:    "append" | "replace" | "section" | "append-to-section"
//       - append:  append content to end of file (create if missing)
//       - replace: overwrite entire file
//       - section: upsert a markdown section; requires `section` field
//                  e.g. section: "## Auto-generated Summary"
//                  If section exists, replaces its content (up to next same-level heading).
//                  If not, appends the section at the end.
//       - append-to-section: append content lines to an existing section (preserves existing lines)
//                  If section not found, creates it with the content.
//   Optional:
//     section: heading text for mode "section"/"append-to-section" (e.g. "## Evening Reflection")

import { NextResponse } from "next/server";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { existsSync } from "node:fs";

const VAULT_ROOT = process.env.OBSIDIAN_VAULT_PATH || resolve(process.env.HOME || "/root", "obsidian-vault");

function auth(request) {
  const token = process.env.INBOX_TOKEN;
  if (!token) return false;
  const header = request.headers.get("authorization") || "";
  return header === `Bearer ${token}`;
}

// Prevent path traversal outside vault
function safePath(relPath) {
  const full = resolve(VAULT_ROOT, relPath);
  if (!full.startsWith(VAULT_ROOT)) return null;
  return full;
}

// Upsert a section in markdown content.
// Finds heading `sectionHeading` and replaces everything until the next heading
// of same or higher level. If not found, appends at end.
function upsertSection(existing, sectionHeading, newContent) {
  const level = (sectionHeading.match(/^#+/) || ["##"])[0].length;
  const headingRegex = new RegExp(
    `^${sectionHeading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`,
    "m"
  );
  const match = headingRegex.exec(existing);

  const sectionBlock = `${sectionHeading}\n${newContent}`;

  if (!match) {
    // Section not found — append
    return existing.trimEnd() + "\n\n" + sectionBlock + "\n";
  }

  // Find end of this section (next heading of same or higher level)
  const afterHeading = match.index + match[0].length;
  const nextHeadingRegex = new RegExp(`^#{1,${level}} `, "m");
  const rest = existing.slice(afterHeading);
  const nextMatch = nextHeadingRegex.exec(rest);

  const before = existing.slice(0, match.index);
  const after = nextMatch ? rest.slice(nextMatch.index) : "";

  return before + sectionBlock + "\n\n" + after;
}

// Append content to an existing section without replacing existing lines
function appendToSection(existing, sectionHeading, newContent) {
  const level = (sectionHeading.match(/^#+/) || ["##"])[0].length;
  const headingRegex = new RegExp(
    `^${sectionHeading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`,
    "m"
  );
  const match = headingRegex.exec(existing);

  if (!match) {
    // Section not found — create it with the content
    return existing.trimEnd() + "\n\n" + sectionHeading + "\n" + newContent + "\n";
  }

  // Find end of this section (next heading of same or higher level)
  const afterHeading = match.index + match[0].length;
  const nextHeadingRegex = new RegExp(`^#{1,${level}} `, "m");
  const rest = existing.slice(afterHeading);
  const nextMatch = nextHeadingRegex.exec(rest);

  // Insert new content just before the next section (or at end of section)
  const sectionEnd = nextMatch ? afterHeading + nextMatch.index : existing.length;
  const before = existing.slice(0, sectionEnd).trimEnd();
  const after = existing.slice(sectionEnd);

  return before + "\n" + newContent + "\n" + after;
}

export async function POST(request) {
  if (!auth(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const { path: relPath, content, mode = "append", section } = body;

  if (!relPath || typeof content !== "string") {
    return NextResponse.json({ error: "path and content are required" }, { status: 400 });
  }

  const fullPath = safePath(relPath);
  if (!fullPath) {
    return NextResponse.json({ error: "Invalid path" }, { status: 400 });
  }

  try {
    // Ensure parent directory exists
    const dir = dirname(fullPath);
    if (!existsSync(dir)) {
      await mkdir(dir, { recursive: true });
    }

    let existing = "";
    try {
      existing = await readFile(fullPath, "utf-8");
    } catch {
      // File doesn't exist yet — start empty
    }

    let result;
    if (mode === "replace") {
      result = content;
    } else if (mode === "section") {
      if (!section) {
        return NextResponse.json({ error: "section field required for mode 'section'" }, { status: 400 });
      }
      result = upsertSection(existing, section, content);
    } else if (mode === "append-to-section") {
      if (!section) {
        return NextResponse.json({ error: "section field required for mode 'append-to-section'" }, { status: 400 });
      }
      result = appendToSection(existing, section, content);
    } else {
      // append
      result = existing ? existing.trimEnd() + "\n\n" + content + "\n" : content + "\n";
    }

    await writeFile(fullPath, result, "utf-8");

    return NextResponse.json({ ok: true, path: relPath, bytes: Buffer.byteLength(result) });
  } catch (err) {
    console.error("[obsidian-write]", err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

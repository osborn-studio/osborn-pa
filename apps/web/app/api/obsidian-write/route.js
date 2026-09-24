// app/api/obsidian-write/route.js
// Obsidian vault file writer — called by TideBot (remote) to write local files
//
// POST /api/obsidian-write (private INTEGRATION_TOKEN or owner session)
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
import { privilegedAuth } from "../lib/auth/integration-auth.js";
import { resolveVaultWritePath } from "./vault-path.js";

const VAULT_ROOT = process.env.OBSIDIAN_VAULT_PATH
  ? resolve(/*turbopackIgnore: true*/ process.env.OBSIDIAN_VAULT_PATH)
  : resolve(/*turbopackIgnore: true*/ process.env.HOME || "/root", "obsidian-vault");

async function auth(request) {
  return privilegedAuth(request);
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
  if (!(await auth(request))) {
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

  try {
    await mkdir(VAULT_ROOT, { recursive: true });
    const fullPath = await resolveVaultWritePath(VAULT_ROOT, relPath);
    if (!fullPath) {
      return NextResponse.json({ error: "Invalid path" }, { status: 400 });
    }

    // Ensure parent directory exists
    const dir = dirname(fullPath);
    await mkdir(dir, { recursive: true });

    let existing = "";
    try {
      existing = await readFile(fullPath, "utf-8");
    } catch (error) {
      // Only a missing file is safe to create. Never turn a failed read of
      // an existing note into an empty buffer and overwrite its contents.
      if (error?.code !== "ENOENT") throw error;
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
  } catch {
    // Filesystem errors may contain private absolute paths or note text.
    console.error("[obsidian-write] vault_write_failed");
    return NextResponse.json({ error: "vault_write_failed" }, { status: 500 });
  }
}

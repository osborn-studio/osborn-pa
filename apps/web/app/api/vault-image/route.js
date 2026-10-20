// app/api/vault-image/route.js — Serve images from Obsidian vault _attachments
// GET /api/vault-image?path=_attachments/abc123/img-xxx.jpg
// Auth: Bearer integration token or authenticated Supabase session
// Only serves files from _attachments/ directory (security)

import { NextResponse } from "next/server";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { existsSync } from "node:fs";
import { ownerAdmin } from "../lib/auth/integration-auth.js";

const VAULT = process.env.OBSIDIAN_VAULT_PATH || resolve(process.env.HOME || "/root", "obsidian-vault");

const MIME_TYPES = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
};

async function auth(request) {
  // Private INTEGRATION_TOKEN bearer or an admin Supabase session (ownerAdmin).
  // Browser <img> requests carry the session cookies automatically.
  return ownerAdmin(request);
}

export async function GET(request) {
  const gate = await auth(request);
  if (!gate.ok) {
    return new NextResponse(gate.error, { status: gate.status });
  }

  const url = new URL(request.url);
  const imgPath = url.searchParams.get("path");
  if (!imgPath) {
    return new NextResponse("path parameter required", { status: 400 });
  }

  // Security: only allow _attachments/ paths, block traversal
  if (!imgPath.startsWith("_attachments/") || imgPath.includes("..")) {
    return new NextResponse("Forbidden", { status: 403 });
  }

  const filePath = resolve(VAULT, imgPath);
  if (!filePath.startsWith(VAULT)) {
    return new NextResponse("Forbidden", { status: 403 });
  }

  if (!existsSync(filePath)) {
    return new NextResponse("Not found", { status: 404 });
  }

  try {
    const data = await readFile(filePath);
    const ext = imgPath.match(/\.\w+$/)?.[0]?.toLowerCase() || ".jpg";
    const contentType = MIME_TYPES[ext] || "application/octet-stream";

    return new NextResponse(data, {
      headers: {
        "Content-Type": contentType,
        "Cache-Control": "public, max-age=31536000, immutable",
      },
    });
  } catch (err) {
    return new NextResponse("Error reading file", { status: 500 });
  }
}

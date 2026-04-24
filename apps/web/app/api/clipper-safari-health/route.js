import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const PUBLIC_ROOT = resolve(process.cwd(), "public", "clipper-safari");
const BUNDLE_PATH = resolve(PUBLIC_ROOT, "content-bundle.js");
const MANIFEST_PATH = resolve(PUBLIC_ROOT, "manifest.json");

function sha256Hex(input) {
  return createHash("sha256").update(input).digest("hex");
}

async function readJson(path) {
  const text = await readFile(path, "utf8");
  return JSON.parse(text);
}

export async function GET() {
  try {
    const [bundle, manifest] = await Promise.all([
      readFile(BUNDLE_PATH),
      readJson(MANIFEST_PATH),
    ]);

    const bundleSha = sha256Hex(bundle);
    const bundleBytes = bundle.byteLength;
    const manifestMatches =
      manifest.bundle_sha256 === bundleSha &&
      manifest.bundle_bytes === bundleBytes &&
      manifest.bundle_url === "/clipper-safari/content-bundle.js";

    return NextResponse.json({
      ok: true,
      bundle: {
        path: "/clipper-safari/content-bundle.js",
        bytes: bundleBytes,
        sha256: bundleSha,
      },
      manifest,
      manifestMatches,
      checkedAt: new Date().toISOString(),
    });
  } catch (error) {
    return NextResponse.json({
      ok: false,
      error: error.message,
      checkedAt: new Date().toISOString(),
    }, { status: 500 });
  }
}

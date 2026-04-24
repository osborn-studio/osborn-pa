#!/usr/bin/env node
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const root = resolve(new URL("..", import.meta.url).pathname);
const bundlePath = resolve(root, "apps/web/public/clipper-safari/content-bundle.js");
const manifestPath = resolve(root, "apps/web/public/clipper-safari/manifest.json");
const minBytes = Number(process.env.SAFARI_BUNDLE_MIN_BYTES || 1024);
const remoteBase = process.env.BASE_URL || process.env.SAFARI_BUNDLE_BASE_URL || "";

function sha256Hex(input) {
  return createHash("sha256").update(input).digest("hex");
}

async function verifyLocal() {
  const bundle = await readFile(bundlePath);
  const manifestText = await readFile(manifestPath, "utf8");
  const manifest = JSON.parse(manifestText);
  const bundleSha = sha256Hex(bundle);
  const errors = [];

  if (!manifest.version) errors.push("manifest.version missing");
  if (manifest.bundle_url !== "/clipper-safari/content-bundle.js") {
    errors.push(`manifest.bundle_url unexpected: ${manifest.bundle_url}`);
  }
  if (bundle.byteLength < minBytes) {
    errors.push(`bundle too small: ${bundle.byteLength} bytes < ${minBytes}`);
  }
  if (!manifest.bundle_sha256) {
    errors.push("manifest.bundle_sha256 missing");
  } else if (manifest.bundle_sha256 !== bundleSha) {
    errors.push(`manifest.bundle_sha256 mismatch: expected ${manifest.bundle_sha256}, got ${bundleSha}`);
  }
  if (typeof manifest.bundle_bytes !== "number") {
    errors.push("manifest.bundle_bytes missing or invalid");
  } else if (manifest.bundle_bytes !== bundle.byteLength) {
    errors.push(`manifest.bundle_bytes mismatch: expected ${manifest.bundle_bytes}, got ${bundle.byteLength}`);
  }

  return {
    ok: errors.length === 0,
    bundleBytes: bundle.byteLength,
    bundleSha,
    manifest,
    errors,
  };
}

async function verifyRemote(expectedSha) {
  if (!remoteBase) {
    return { skipped: true, reason: "BASE_URL not set" };
  }

  const base = remoteBase.replace(/\/$/, "");
  const bundleUrl = `${base}/clipper-safari/content-bundle.js`;
  const manifestUrl = `${base}/clipper-safari/manifest.json`;
  const errors = [];

  const [bundleRes, manifestRes] = await Promise.all([
    fetch(bundleUrl),
    fetch(manifestUrl),
  ]);

  if (!bundleRes.ok) errors.push(`remote bundle status ${bundleRes.status}`);
  if (!manifestRes.ok) errors.push(`remote manifest status ${manifestRes.status}`);

  let remoteSha = null;
  let remoteBytes = null;
  let manifest = null;

  if (bundleRes.ok) {
    const body = Buffer.from(await bundleRes.arrayBuffer());
    remoteSha = sha256Hex(body);
    remoteBytes = body.byteLength;
    if (remoteBytes < minBytes) {
      errors.push(`remote bundle too small: ${remoteBytes} bytes < ${minBytes}`);
    }
    if (expectedSha && remoteSha !== expectedSha) {
      errors.push(`remote bundle sha mismatch: expected ${expectedSha}, got ${remoteSha}`);
    }
  }

  if (manifestRes.ok) {
    manifest = await manifestRes.json();
    if (expectedSha && manifest.bundle_sha256 !== expectedSha) {
      errors.push(`remote manifest sha mismatch: expected ${expectedSha}, got ${manifest.bundle_sha256}`);
    }
  }

  return {
    skipped: false,
    ok: errors.length === 0,
    bundleUrl,
    manifestUrl,
    remoteSha,
    remoteBytes,
    manifest,
    errors,
  };
}

const local = await verifyLocal();
const remote = await verifyRemote(local.bundleSha);

const report = {
  ok: local.ok && (remote.skipped || remote.ok),
  local,
  remote,
};

console.log(JSON.stringify(report, null, 2));

if (!report.ok) {
  process.exit(1);
}

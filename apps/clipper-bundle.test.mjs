// Verifies the published Safari remote bundle the way the thin shell uses it: the script is run as
// new Function("OSBORN_CTX", src)(ctx) inside a real DOM (jsdom) and clip({pageUrl, document}) must
// extract real articles. Spec: docs/superpowers/specs/2026-10-23-clipper-public-bundle-design.md (I1, I4).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const appsDir = dirname(fileURLToPath(import.meta.url));
const publicDir = resolve(appsDir, "web/public/clipper-safari");
const bundleBytes = readFileSync(`${publicDir}/content-bundle.js`);
const bundleSource = bundleBytes.toString("utf8");
const manifest = JSON.parse(readFileSync(`${publicDir}/manifest.json`, "utf8"));
const release = JSON.parse(readFileSync(resolve(appsDir, "clipper-chrome/release.json"), "utf8"));
const extensionManifest = JSON.parse(readFileSync(resolve(appsDir, "clipper-chrome/manifest.json"), "utf8"));

const FIXTURE_URL = "https://example.com/post";
const fixture = (name) => readFileSync(resolve(appsDir, `clipper-fixtures/${name}.html`), "utf8");

// jsdom does not implement the browser's innerText. The no-article fallback reads
// document.body.innerText, so this TEST-ONLY shim approximates it with textContent. Production
// behavior is unchanged; real-browser fallback text is covered by the manual acceptance steps in
// apps/clipper-chrome/README.md.
function installInnerTextShim(window) {
  Object.defineProperty(window.HTMLElement.prototype, "innerText", {
    configurable: true,
    get() { return this.textContent; },
  });
}

// Mirrors the thin shell: new Function("OSBORN_CTX", src)(ctx), executed in the page's realm so
// self/document/window resolve to the fixture window.
async function runClip(src, html, ctx = {}, prepare) {
  const dom = new JSDOM(html, { url: FIXTURE_URL, runScripts: "outside-only" });
  const { window } = dom;
  installInnerTextShim(window);
  if (prepare) prepare(window);
  new window.Function("OSBORN_CTX", src)(ctx);
  const api = window.__OSBORN_CLIPPER__;
  assert.equal(typeof api?.clip, "function", "bundle must register self.__OSBORN_CLIPPER__.clip");
  const result = await api.clip({ pageUrl: FIXTURE_URL, document: window.document });
  const version = api.version;
  window.close();
  return { result, version };
}

const SUCCESS_KEYS = ["bundleSource", "bundleVersion", "content", "excerpt", "fallback", "imageCount", "length", "missedImages", "ok", "title"];

// Fixture-specific expectations; every one must hold for the real bundle.
const EXPECTATIONS = {
  article: (r) => {
    assert.equal(r.fallback, false);
    assert.equal(r.title, "Canonical Memory Notes - Example Blog");
    assert.ok(r.content.includes("Paragraph 3: the clipper pipeline keeps canonical identity"));
    assert.ok(r.content.includes("## Why identity matters"));
    for (const chrome of ["NAVHOME", "NAVPRICING", "FOOTERLEGAL"]) assert.ok(!r.content.includes(chrome), `${chrome} leaked into content`);
    assert.ok(r.content.includes("```\nconst answer = 42;\nconsole.log(answer);\n```"), "code block");
    assert.ok(r.content.includes("| Layer | Owner |\n| --- | --- |\n| Capture | Clients |\n| Canonical | PA Cloud |"), "table");
    assert.ok(r.content.includes("[full spec](https://example.com/spec)"));
    assert.ok(r.content.includes("[us](mailto:hi@example.com)"));
    assert.ok(r.content.includes("ignore this trap"), "javascript: link keeps its text");
    assert.ok(!r.content.includes("javascript:"), "javascript: link must be removed");
    assert.ok(r.content.includes("![First figure](https://example.com/img/one.png)"));
    assert.ok(r.content.includes("- Alpha item\n- Beta item"));
    assert.ok(r.content.includes("## 图片内容") && r.content.includes("![](https://example.com/img/banner.jpg)"), "background-image gallery");
    assert.equal(r.imageCount, 3);
    assert.equal(r.missedImages, 3, "missedImages is the total scanned count (frozen shell contract)");
    assert.equal(r.length, r.content.length);
  },
  short: (r) => {
    assert.equal(r.fallback, false);
    assert.equal(r.title, "Short Update");
    assert.ok(r.content.includes("SHORTMARKER: the deployment finished without incident"));
    assert.ok(r.content.includes("![Status](https://example.com/img/short.png)"));
    assert.equal(r.imageCount, 1);
  },
  plain: (r) => {
    assert.equal(r.fallback, true, "page without article structure must use the body fallback");
    assert.equal(r.title, "Plain Widget Page");
    assert.ok(r.content.startsWith("\n## 图片内容\n\n![](https://example.com/img/widget.png)"));
    assert.equal(r.excerpt, "", "remote fallback excerpt is empty (frozen shell contract)");
    assert.equal(r.imageCount, 1);
  },
};

function assertManifestMatches(bytes, mf) {
  assert.deepEqual(Object.keys(mf), ["version", "bundle_url", "bundle_sha256", "bundle_bytes", "built_at", "source_sha", "min_shell_version"]);
  assert.equal(mf.bundle_url, "/clipper-safari/content-bundle.js");
  assert.equal(mf.bundle_sha256, createHash("sha256").update(bytes).digest("hex"));
  assert.equal(mf.bundle_bytes, bytes.byteLength);
  assert.ok(mf.bundle_bytes >= 60000, "bundle suspiciously small");
}

// Full acceptance check, reused for the negative (placeholder) bundles below.
async function checkBundle(src, mf, bytes = Buffer.from(src, "utf8")) {
  assertManifestMatches(bytes, mf);
  assert.ok(!/\bchrome\./.test(src) && !/\bbrowser\./.test(src), "remote bundle must not use extension APIs");
  const contents = new Set();
  for (const name of Object.keys(EXPECTATIONS)) {
    const { result, version } = await runClip(src, fixture(name));
    assert.equal(result.ok, true, `${name}: ${result.error ?? ""}`);
    assert.deepEqual(Object.keys(result).sort(), SUCCESS_KEYS, `${name}: success shape`);
    assert.equal(version, mf.version, "__OSBORN_CLIPPER__.version must equal manifest.version");
    assert.equal(result.bundleVersion, mf.version);
    assert.equal(result.bundleSource, "remote");
    EXPECTATIONS[name](result);
    contents.add(result.content);
  }
  assert.equal(contents.size, 3, "fixtures must produce distinct content");
}

// ---- The published bundle must pass. ----
await checkBundle(bundleSource, manifest, bundleBytes);

// Version/date come from release.json and flow to every artifact.
assert.equal(manifest.version, release.version);
assert.equal(manifest.built_at, release.released_at);
assert.equal(extensionManifest.version, release.version);
assert.equal(manifest.min_shell_version, "1.1.0");
assert.match(manifest.source_sha, /^[0-9a-f]{12}$/);

// Frozen contract details: bundleSource follows OSBORN_CTX.source; failures return {ok:false,error}.
{
  const { result } = await runClip(bundleSource, fixture("short"), { source: "shell-test" });
  assert.equal(result.bundleSource, "shell-test");
  const failed = await runClip(bundleSource, fixture("short"), {}, (window) => {
    window.Document.prototype.cloneNode = function () { throw new Error("boom"); };
  });
  assert.equal(JSON.stringify(failed.result), JSON.stringify({ ok: false, error: "boom" }));
}

// ---- Negative controls: placeholder bundles must be rejected. ----
function fakeBundle(body) {
  const src = `(function(OSBORN_CTX){ ${body}\n/*${"x".repeat(70000)}*/ })(typeof OSBORN_CTX !== 'undefined' ? OSBORN_CTX : {});\n`;
  const bytes = Buffer.from(src, "utf8");
  const mf = {
    ...manifest,
    bundle_sha256: createHash("sha256").update(bytes).digest("hex"),
    bundle_bytes: bytes.byteLength,
  };
  return { src, mf };
}
const placeholders = {
  "padding with constant output": `self.__OSBORN_CLIPPER__ = { version: ${JSON.stringify(manifest.version)}, clip: async () => ({ ok: true, title: "t", content: "constant", excerpt: "", length: 8, imageCount: 0, missedImages: 0, fallback: false, bundleVersion: ${JSON.stringify(manifest.version)}, bundleSource: "remote" }) };`,
  "fallback-only": `self.__OSBORN_CLIPPER__ = { version: ${JSON.stringify(manifest.version)}, clip: async () => { const b = document.body.innerText.trim(); return { ok: true, title: document.title, content: b, excerpt: "", length: b.length, imageCount: 0, missedImages: 0, fallback: true, bundleVersion: ${JSON.stringify(manifest.version)}, bundleSource: "remote" }; } };`,
};
for (const [label, body] of Object.entries(placeholders)) {
  const { src, mf } = fakeBundle(body);
  await assert.rejects(() => checkBundle(src, mf), undefined, `placeholder bundle (${label}) must fail acceptance`);
}

console.log("clipper remote bundle ok");

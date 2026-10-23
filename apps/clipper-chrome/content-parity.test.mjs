// Runs the generated extension content.js (message entry point) in jsdom and checks that
//  - the extension response shape is unchanged (spec I1), and
//  - its Markdown equals the Safari remote bundle's Markdown for the same fixture (spec I2).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const chromeDir = dirname(fileURLToPath(import.meta.url));
const appsDir = resolve(chromeDir, "..");
const readability = readFileSync(`${chromeDir}/readability.js`, "utf8");
const contentJs = readFileSync(`${chromeDir}/content.js`, "utf8");
const bundle = readFileSync(`${appsDir}/web/public/clipper-safari/content-bundle.js`, "utf8");
const fixture = (name) => readFileSync(`${appsDir}/clipper-fixtures/${name}.html`, "utf8");
const URL_ = "https://example.com/post";

// Test-only: jsdom lacks innerText (see apps/clipper-bundle.test.mjs); approximate with textContent.
function shim(window) {
  Object.defineProperty(window.HTMLElement.prototype, "innerText", { configurable: true, get() { return this.textContent; } });
}

function loadExtension(html, prepare) {
  const window = new JSDOM(html, { url: URL_, runScripts: "outside-only" }).window;
  shim(window);
  if (prepare) prepare(window);
  const listeners = [];
  window.chrome = { runtime: { onMessage: { addListener: (fn) => listeners.push(fn) } } };
  window.eval(readability); // the popup injects readability.js first
  window.eval(contentJs);
  return { window, listeners };
}

function extract(listeners, msg = { action: "extract" }) {
  const listener = listeners[0];
  return new Promise((resolveResponse) => {
    const ret = listener(msg, {}, (response) => resolveResponse(JSON.parse(JSON.stringify(response))));
    if (ret !== true) resolveResponse({ returned: ret });
  });
}

async function remote(html) {
  const window = new JSDOM(html, { url: URL_, runScripts: "outside-only" }).window;
  shim(window);
  new window.Function("OSBORN_CTX", bundle)({});
  return JSON.parse(JSON.stringify(await window.__OSBORN_CLIPPER__.clip({ pageUrl: URL_, document: window.document })));
}

const SUCCESS_KEYS = ["byline", "content", "excerpt", "imageCount", "length", "missedImages", "ok", "siteName", "title"];
const FALLBACK_KEYS = ["byline", "content", "excerpt", "fallback", "length", "ok", "siteName", "title"];

for (const name of ["article", "short"]) {
  const { listeners } = loadExtension(fixture(name));
  const ext = await extract(listeners);
  const rem = await remote(fixture(name));
  assert.deepEqual(Object.keys(ext).sort(), SUCCESS_KEYS, `${name}: extension success shape`);
  assert.equal(ext.ok, true);
  assert.equal(ext.length, ext.content.length);
  assert.equal(ext.content, rem.content, `${name}: extension and remote bundle Markdown must match`);
  assert.equal(ext.title, rem.title);
  assert.equal(ext.excerpt, rem.excerpt);
  assert.equal(ext.imageCount, rem.imageCount);
  assert.equal(typeof ext.siteName, "string");
  assert.equal(typeof ext.byline, "string");
  if (name === "article") {
    assert.ok(!ext.content.includes("javascript:"), "the shared converter removes javascript: links in the extension too");
    assert.equal(ext.missedImages, 1, "extension missedImages counts only images missing from the Markdown (banner)");
  }
}

{
  const { listeners } = loadExtension(fixture("plain"));
  const ext = await extract(listeners);
  const rem = await remote(fixture("plain"));
  assert.deepEqual(Object.keys(ext).sort(), FALLBACK_KEYS, "extension fallback shape");
  assert.equal(ext.fallback, true);
  assert.equal(ext.siteName, "");
  assert.equal(ext.byline, "");
  assert.equal(ext.content, rem.content);
  assert.equal(ext.excerpt, "var x = 1;".slice(0, 200), "extension fallback excerpt is the body text prefix");
  assert.equal(ext.length, "var x = 1;".length, "extension fallback length is the body text length");
}

// Message handling and the re-injection guard are unchanged.
{
  const { window, listeners } = loadExtension(fixture("short"));
  assert.equal(listeners.length, 1);
  window.eval(contentJs); // second injection into the same page
  assert.equal(listeners.length, 1, "a second injection must not add a second listener");
  assert.deepEqual(await extract(listeners, { action: "other" }), { returned: undefined });
}

// Extraction errors answer {ok:false,error} (with the extension's default message).
{
  const { listeners } = loadExtension(fixture("short"), (window) => {
    window.Document.prototype.cloneNode = function () { throw new Error("boom"); };
  });
  assert.deepEqual(await extract(listeners), { ok: false, error: "boom" });
}

console.log("clipper content parity ok");

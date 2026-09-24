import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const appsDir = dirname(fileURLToPath(import.meta.url));
const chromeBase = resolve(appsDir, "clipper-chrome");
const safariBase = resolve(appsDir, "clipper-safari/OSBORN Clipper/Shared (Extension)/Resources");

function read(path) {
  return readFileSync(path, "utf8");
}

const chromeContent = read(`${chromeBase}/content.js`);
const safariContent = read(`${safariBase}/content.js`);
assert.equal(chromeContent, safariContent);

const chromeManifest = read(`${chromeBase}/manifest.json`);
const safariManifest = read(`${safariBase}/manifest.json`);
assert.equal(chromeManifest, safariManifest);

const chromeHtml = read(`${chromeBase}/popup.html`);
const safariHtml = read(`${safariBase}/popup.html`);
assert.equal(
  chromeHtml.replace('  <script type="module" src="popup.js"></script>', '  <script src="popup.js"></script>'),
  safariHtml
);

const chromeContracts = read(`${chromeBase}/generated/domain-contracts.js`);
const safariContracts = read(`${safariBase}/generated/domain-contracts.js`);
assert.equal(chromeContracts, safariContracts);

const chromeBuilder = read(`${chromeBase}/knowledge-contract.js`);
const safariBuilder = read(`${safariBase}/knowledge-contract.js`);
assert.equal(chromeBuilder, safariBuilder);

const chromePopup = read(`${chromeBase}/popup.js`);
const safariPopup = read(`${safariBase}/popup.js`);
assert.notEqual(chromePopup, safariPopup);
assert.match(chromePopup, /import \{ createKnowledgeSavePayload \}/);
assert.match(chromePopup, /channel: "chrome_clipper"/);
assert.match(safariPopup, /Safari popup is bundled as a plain script/);
assert.doesNotMatch(safariPopup, /^import /m);
assert.match(safariPopup, /channel: "safari_clipper"/);

// The plain Safari bundle must embed the same recovery runtime, changing only channel.
const safariRuntime = chromePopup
  .replace('import { createKnowledgeSavePayload } from "./knowledge-contract.js";', "")
  .replace('channel: "chrome_clipper"', 'channel: "safari_clipper"');
assert.ok(safariPopup.includes(safariRuntime));
assert.doesNotMatch(safariPopup, /^export /m);
assert.match(chromeHtml, /id="pending-list"/);
assert.match(safariHtml, /id="pending-list"/);

// Exercise the real inlining function with drifted contracts; no files emitted.
const generator = read(resolve(appsDir, "../scripts/export-domain-artifacts.mjs"));
const inlineSource = generator.slice(generator.indexOf("function createSafariPopupScript("), generator.indexOf("\nconst popupHtml ="));
const inlineContract = new Function("knowledgeContractModule", "createPopupModule", "INBOX_CHANNELS", "KNOWLEDGE_CHANNEL_ALIASES", "return (" + inlineSource + ")('safari_clipper');");
assert.doesNotThrow(() => inlineContract(chromeBuilder, () => "", [], {}));
assert.throws(() => inlineContract(chromeBuilder.replace("KNOWLEDGE_CHANNELS,", "UNSUPPORTED_CHANNELS,"), () => "", [], {}), /import bindings changed/);
assert.throws(() => inlineContract(chromeBuilder + "\nexport const unsupported = 1;", () => "", [], {}), /Unsupported Safari contract module syntax/);

console.log("clipper integrity ok");

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const chromeBase = "/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/apps/clipper-chrome";
const safariBase = "/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa/apps/clipper-safari/OSBORN Clipper/Shared (Extension)/Resources";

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
assert.equal(chromeHtml, safariHtml);

const chromeContracts = read(`${chromeBase}/generated/domain-contracts.js`);
const safariContracts = read(`${safariBase}/generated/domain-contracts.js`);
assert.equal(chromeContracts, safariContracts);

const chromeBuilder = read(`${chromeBase}/knowledge-contract.js`);
const safariBuilder = read(`${safariBase}/knowledge-contract.js`);
assert.equal(chromeBuilder, safariBuilder);

const chromePopup = read(`${chromeBase}/popup.js`);
const safariPopup = read(`${safariBase}/popup.js`);
assert.notEqual(chromePopup, safariPopup);

const normalizedChromePopup = chromePopup.replace(`channel: "chrome_clipper"`, `channel: "__CHANNEL__"`);
const normalizedSafariPopup = safariPopup.replace(`channel: "safari_clipper"`, `channel: "__CHANNEL__"`);
assert.equal(normalizedChromePopup, normalizedSafariPopup);

console.log("clipper integrity ok");

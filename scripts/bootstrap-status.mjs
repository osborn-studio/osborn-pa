import { existsSync } from "node:fs";

const jsonMode = process.argv.includes("--json");

const requiredPaths = [
  "apps/web",
  "apps/bot-telegram",
  "apps/clipper-chrome",
  "apps/clipper-safari",
  "packages/domain",
  "packages/sdk",
  "packages/prompt-kit",
  "docs/product",
  "docs/architecture",
  "docs/migration",
  "archive/skill-prototype",
  "archive/github-mirrors",
];

const requiredAutomationPaths = [
  ".github/workflows/monorepo-health.yml",
  "scripts/workflow-integrity.test.mjs",
  "docs/migration/CI_BASELINE.md",
];

const requiredGeneratedPaths = [
  "packages/domain/generated/contracts.json",
  "apps/clipper-chrome/generated/domain-contracts.js",
  "apps/clipper-chrome/knowledge-contract.js",
  "apps/clipper-chrome/content.js",
  "apps/clipper-chrome/popup.js",
  "apps/clipper-chrome/popup.html",
  "apps/clipper-chrome/manifest.json",
  "apps/clipper-safari/OSBORN Clipper/Shared (Extension)/Resources/generated/domain-contracts.js",
  "apps/clipper-safari/OSBORN Clipper/Shared (Extension)/Resources/knowledge-contract.js",
  "apps/clipper-safari/OSBORN Clipper/Shared (Extension)/Resources/content.js",
  "apps/clipper-safari/OSBORN Clipper/Shared (Extension)/Resources/popup.js",
  "apps/clipper-safari/OSBORN Clipper/Shared (Extension)/Resources/popup.html",
  "apps/clipper-safari/OSBORN Clipper/Shared (Extension)/Resources/manifest.json",
];

const missing = requiredPaths.filter((path) => !existsSync(new URL(`../${path}`, import.meta.url)));
const missingAutomation = requiredAutomationPaths.filter((path) => !existsSync(new URL(`../${path}`, import.meta.url)));
const missingGenerated = requiredGeneratedPaths.filter((path) => !existsSync(new URL(`../${path}`, import.meta.url)));
const ok = missing.length === 0 && missingAutomation.length === 0 && missingGenerated.length === 0;

const status = {
  workspace: "osborn-pa",
  ok,
  missing: {
    paths: missing,
    automation: missingAutomation,
    generated: missingGenerated,
  },
};

if (jsonMode) {
  console.log(JSON.stringify(status, null, 2));
} else {
  if (ok) {
    console.log("osborn-pa bootstrap ready");
  } else {
    if (missing.length > 0) {
      console.log("missing paths:");
      for (const path of missing) console.log(`- ${path}`);
    }
    if (missingAutomation.length > 0) {
      console.log("missing automation assets:");
      for (const path of missingAutomation) console.log(`- ${path}`);
    }
    if (missingGenerated.length > 0) {
      console.log("missing generated artifacts:");
      for (const path of missingGenerated) console.log(`- ${path}`);
      console.log('hint: run "npm run build:contracts"');
    }
  }
}

if (!ok) {
  process.exitCode = 1;
}

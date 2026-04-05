import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const rootDir = path.resolve(import.meta.dirname, "..");
const workflowPath = path.join(rootDir, ".github", "workflows", "monorepo-health.yml");
const packageJsonPath = path.join(rootDir, "package.json");

const workflow = fs.readFileSync(workflowPath, "utf8");
const pkg = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));

function expectIncludes(text, snippet, label) {
  assert.ok(
    text.includes(snippet),
    `${label} is missing expected snippet: ${snippet}`,
  );
}

expectIncludes(workflow, "name: Monorepo Health", "workflow");
expectIncludes(workflow, "on:", "workflow");
expectIncludes(workflow, "push:", "workflow");
expectIncludes(workflow, "pull_request:", "workflow");
expectIncludes(workflow, "workflow_dispatch:", "workflow");
expectIncludes(workflow, "uses: actions/checkout@v4", "workflow");
expectIncludes(workflow, "uses: actions/setup-node@v4", "workflow");
expectIncludes(workflow, 'node-version: "20"', "workflow");
expectIncludes(workflow, 'cache: "npm"', "workflow");
expectIncludes(workflow, "uses: actions/setup-python@v5", "workflow");
expectIncludes(workflow, 'python-version: "3.11"', "workflow");
expectIncludes(workflow, "timeout-minutes: 20", "workflow");
expectIncludes(workflow, "run: npm ci", "workflow");
expectIncludes(
  workflow,
  "python -m pip install pytest -r apps/bot-telegram/requirements.txt",
  "workflow",
);

for (const pathSnippet of [
  '".github/workflows/monorepo-health.yml"',
  '"package.json"',
  '"package-lock.json"',
  '"apps/**"',
  '"packages/**"',
  '"scripts/**"',
  '"docs/**"',
]) {
  expectIncludes(workflow, pathSnippet, "workflow");
}

for (const scriptName of ["ci:governance", "ci:workspace", "ci:all"]) {
  assert.ok(pkg.scripts[scriptName], `package.json is missing script ${scriptName}`);
  expectIncludes(workflow, `npm run ${scriptName}`, "workflow");
}

console.log("workflow integrity ok");

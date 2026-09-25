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
expectIncludes(workflow, 'node-version: "22"', "workflow");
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
}

expectIncludes(workflow, "run: npm run ci:all", "workflow");
for (const [aggregate, members] of Object.entries({
  "ci:all": ["ci:workspace", "test:web", "test:bot", "test:clipper", "test:safari-clipper"],
  "ci:workspace": ["ci:governance", "test:shared"],
})) {
  const commands = pkg.scripts[aggregate].split("&&").map(command => command.trim());
  for (const member of members) assert.ok(commands.includes(`npm run ${member}`), `${aggregate} must retain ${member}`);
}
assert.equal((workflow.match(/run: npm run ci:(?:all|workspace|governance)\b/g) || []).length, 1);
console.log("workflow integrity ok");

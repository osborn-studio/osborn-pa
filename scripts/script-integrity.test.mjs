import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

const rootDir = path.resolve(import.meta.dirname, "..");
const packageJsonPath = path.join(rootDir, "package.json");
const botDeployPath = path.join(rootDir, "apps", "bot-telegram", "deploy.sh");
const pkg = JSON.parse(readFileSync(packageJsonPath, "utf8"));
const scripts = pkg.scripts;
const botDeploy = readFileSync(botDeployPath, "utf8");

function expectScript(name) {
  assert.ok(scripts[name], `missing script: ${name}`);
  return scripts[name];
}

function expectIncludes(scriptName, snippet) {
  assert.match(
    expectScript(scriptName),
    new RegExp(snippet.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    `${scriptName} should include ${snippet}`,
  );
}

function expectExcludes(scriptName, snippet) {
  assert.doesNotMatch(
    expectScript(scriptName),
    new RegExp(snippet.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    `${scriptName} should not include ${snippet}`,
  );
}

expectIncludes("sync:safe", "npm run sync:archive");
expectIncludes("refresh:workspace", "npm run sync:safe");
expectIncludes("refresh:workspace", "npm run verify:workspace");

expectIncludes("doctor:workspace", "npm run status:workspace");
expectIncludes("doctor:workspace", "npm run report:workspace");
expectIncludes("doctor:workspace", "npm run verify:workspace");

expectIncludes("verify:generated", "npm run check:contracts");
expectIncludes("verify:generated", "npm run test:artifact-integrity");
expectIncludes("verify:generated", "npm run test:clipper-integrity");

expectIncludes("verify:workspace", "npm run bootstrap:status");
expectIncludes("verify:workspace", "npm run test:bootstrap-status");
expectIncludes("verify:workspace", "npm run verify:generated");
expectIncludes("verify:workspace", "npm run check:workspace-report");
expectIncludes("verify:workspace", "npm run test:sync-policy");
expectIncludes("verify:workspace", "npm run test:workflow-integrity");

expectIncludes("ci:governance", "npm run bootstrap:status");
expectIncludes("ci:governance", "npm run check:contracts");
expectIncludes("ci:governance", "npm run check:workspace-report");
expectIncludes("ci:governance", "npm run test:sync-policy");
expectIncludes("ci:governance", "npm run test:workspace-readonly");
expectIncludes("ci:governance", "npm run test:workflow-integrity");
expectExcludes("ci:governance", "npm run test:workspace-tools");
expectExcludes("ci:governance", "npm run report:workspace");

expectIncludes("ci:workspace", "npm run ci:governance");
expectIncludes("ci:workspace", "npm run test:shared");

expectIncludes("ci:all", "npm run ci:workspace");
expectIncludes("ci:all", "npm run test:web");
expectIncludes("ci:all", "npm run test:bot");
expectIncludes("ci:all", "npm run test:clipper");
expectIncludes("ci:all", "npm run test:safari-clipper");

expectIncludes("test:governance", "npm run test:workspace-readonly");
expectIncludes("test:governance", "npm run test:workspace-tools");
expectIncludes("test:governance", "npm run test:doctor-workspace");

expectIncludes("test:all", "npm run test:shared");
expectIncludes("test:all", "npm run test:web");
expectIncludes("test:all", "npm run test:bot");
expectIncludes("test:all", "npm run test:clipper");
expectIncludes("test:all", "npm run test:safari-clipper");
expectIncludes("test:all", "npm run test:governance");

assert.doesNotMatch(botDeploy, /TELEGRAM_TOKEN="\d+:[^"]+"/, "bot deploy script must not contain a Telegram token");
assert.doesNotMatch(botDeploy, /AUTHORIZED_CHAT_ID="\d+"/, "bot deploy script must not contain a private chat id");
assert.doesNotMatch(botDeploy, /HUMANER_INBOX_TOKEN="[^$][^"]+"/, "bot deploy script must not contain an inbox token");
assert.match(botDeploy, /:\s*"\$\{TELEGRAM_TOKEN:\?/, "bot deploy script must require TELEGRAM_TOKEN from the environment");
assert.match(botDeploy, /:\s*"\$\{AUTHORIZED_CHAT_ID:\?/, "bot deploy script must require AUTHORIZED_CHAT_ID from the environment");
assert.match(botDeploy, /:\s*"\$\{HUMANER_INBOX_TOKEN:\?/, "bot deploy script must require HUMANER_INBOX_TOKEN from the environment");

console.log("script integrity ok");

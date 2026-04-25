import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const workspace = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const statusScript = `${workspace}/scripts/workspace-status.mjs`;
const reportScript = `${workspace}/scripts/workspace-report.mjs`;

const statusResult = spawnSync("node", [statusScript, "--json"], {
  cwd: workspace,
  encoding: "utf8",
});

assert.equal(statusResult.status, 0, "expected workspace-status --json to succeed");

const status = JSON.parse(statusResult.stdout);
assert.equal(status.workspace, "osborn-pa");
assert.equal(typeof status.ok, "boolean");
assert.ok(status.sections.apps);
assert.ok(status.sections.packages);
assert.ok(status.sections.generated);
assert.ok(status.sections.docs);
assert.ok(status.sections.automation);
assert.ok(status.checks.bootstrap);
assert.ok(status.checks.contracts);
assert.ok(status.checks["sync-policy"]);
assert.ok(status.checks.workflow);
assert.ok(Array.isArray(status.recommended));

const reportCheckResult = spawnSync("node", [reportScript, "--check"], {
  cwd: workspace,
  encoding: "utf8",
});

assert.equal(reportCheckResult.status, 0, "expected workspace-report --check to succeed");
assert.match(reportCheckResult.stdout, /workspace status report is up to date/);

console.log("workspace readonly ok");

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const workspace = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const statusScript = `${workspace}/scripts/workspace-status.mjs`;
const reportScript = `${workspace}/scripts/workspace-report.mjs`;
const reportFile = `${workspace}/docs/migration/WORKSPACE_STATUS.md`;
const reportJsonFile = `${workspace}/docs/migration/WORKSPACE_STATUS.json`;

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

const reportResult = spawnSync("node", [reportScript], {
  cwd: workspace,
  encoding: "utf8",
});

assert.equal(reportResult.status, 0, "expected workspace-report to succeed");
assert.match(reportResult.stdout, /workspace status report written to/);
assert.match(reportResult.stdout, /workspace status json written to/);
assert.ok(existsSync(reportFile), "expected workspace status report file to exist");
assert.ok(existsSync(reportJsonFile), "expected workspace status json file to exist");

const report = readFileSync(reportFile, "utf8");
assert.match(report, /^# Workspace Status/m);
assert.match(report, /## Section Summary/m);
assert.match(report, /## Checks/m);
assert.match(report, /## CI Entry/m);
assert.match(report, /## Recommended/m);

const reportJson = JSON.parse(readFileSync(reportJsonFile, "utf8"));
assert.equal(reportJson.workspace, "osborn-pa");
assert.ok(reportJson.checks.bootstrap);
assert.ok(Array.isArray(reportJson.recommended));

const reportCheckResult = spawnSync("node", [reportScript, "--check"], {
  cwd: workspace,
  encoding: "utf8",
});

assert.equal(reportCheckResult.status, 0, "expected workspace-report --check to succeed");
assert.match(reportCheckResult.stdout, /workspace status report is up to date/);

console.log("workspace tools ok");

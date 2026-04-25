import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const workspace = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const script = `${workspace}/scripts/bootstrap-status.mjs`;

const result = spawnSync("node", [script], {
  cwd: workspace,
  encoding: "utf8",
});

assert.equal(result.status, 0, "expected bootstrap-status to succeed");
assert.match(result.stdout, /osborn-pa bootstrap ready/);
assert.equal(result.stderr, "");

const jsonResult = spawnSync("node", [script, "--json"], {
  cwd: workspace,
  encoding: "utf8",
});

assert.equal(jsonResult.status, 0, "expected bootstrap-status --json to succeed");

const json = JSON.parse(jsonResult.stdout);
assert.equal(json.workspace, "osborn-pa");
assert.equal(json.ok, true);
assert.deepEqual(json.missing.paths, []);
assert.deepEqual(json.missing.automation, []);
assert.deepEqual(json.missing.generated, []);

console.log("bootstrap status ok");

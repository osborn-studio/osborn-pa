import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const workspace = "/Users/osborn/Developer/ClaudeCode/01_active/osborn-pa";

const result = spawnSync("npm", ["run", "doctor:workspace"], {
  cwd: workspace,
  encoding: "utf8",
});

assert.equal(result.status, 0, "expected doctor:workspace to succeed");
assert.match(result.stdout, /OSBORN PA workspace status/);
assert.match(result.stdout, /workspace status report written to/);
assert.match(result.stdout, /workspace status json written to/);
assert.match(result.stdout, /osborn-pa bootstrap ready/);
assert.match(result.stdout, /workflow integrity ok/);

console.log("doctor workspace ok");

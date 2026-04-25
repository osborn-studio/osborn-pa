import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const workspace = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const script = `${workspace}/scripts/sync-legacy-into-monorepo.sh`;
const protectedModes = ["packages", "web", "bot", "clipper", "all"];

for (const mode of protectedModes) {
  const result = spawnSync("bash", [script, mode], {
    cwd: workspace,
    encoding: "utf8",
  });

  assert.equal(
    result.status,
    2,
    `expected protected mode "${mode}" to exit with code 2, got ${result.status}`
  );
  assert.match(result.stderr, /refusing to sync mode/);
  assert.match(result.stderr, /ALLOW_TARGET_OVERWRITE=1/);
}

const syntaxCheck = spawnSync("bash", ["-n", script], {
  cwd: workspace,
  encoding: "utf8",
});

assert.equal(syntaxCheck.status, 0, "expected sync script to pass bash -n");

console.log("sync policy ok");

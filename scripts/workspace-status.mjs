import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";

const workspaceRoot = new URL("../", import.meta.url);
const jsonMode = process.argv.includes("--json");

const sections = {
  apps: [
    "apps/web",
    "apps/bot-telegram",
    "apps/clipper-chrome",
    "apps/clipper-safari",
  ],
  packages: [
    "packages/domain",
    "packages/sdk",
    "packages/prompt-kit",
  ],
  generated: [
    "packages/domain/generated/contracts.json",
    "apps/clipper-chrome/generated/domain-contracts.js",
    "apps/clipper-safari/OSBORN Clipper/Shared (Extension)/Resources/generated/domain-contracts.js",
  ],
  docs: [
    "docs/migration/BOOTSTRAP_STATUS.md",
    "docs/migration/DEVELOPER_WORKFLOW.md",
    "docs/architecture/GENERATED_ASSETS.md",
    "docs/migration/CI_BASELINE.md",
  ],
  automation: [
    ".github/workflows/monorepo-health.yml",
  ],
};

function has(path) {
  return existsSync(new URL(path, workspaceRoot));
}

function checkScript(command, args = []) {
  const result = spawnSync(command, args, {
    cwd: new URL(".", workspaceRoot),
    encoding: "utf8",
  });

  return {
    ok: result.status === 0,
    status: result.status ?? 1,
    stdout: (result.stdout || "").trim(),
    stderr: (result.stderr || "").trim(),
  };
}

function summarizeSection(name, paths) {
  const missing = paths.filter((path) => !has(path));
  return {
    name,
    total: paths.length,
    present: paths.length - missing.length,
    missing,
  };
}

const summary = Object.entries(sections).map(([name, paths]) => summarizeSection(name, paths));
const bootstrap = checkScript("node", ["scripts/bootstrap-status.mjs", "--json"]);
const bootstrapData = bootstrap.stdout ? JSON.parse(bootstrap.stdout) : null;
const contracts = checkScript("node", ["scripts/export-domain-artifacts.mjs", "--check"]);
const syncPolicy = checkScript("node", ["scripts/sync-policy.test.mjs"]);
const workflowIntegrity = checkScript("node", ["scripts/workflow-integrity.test.mjs"]);
const status = {
  workspace: "osborn-pa",
  ok:
    bootstrap.ok &&
    contracts.ok &&
    syncPolicy.ok &&
    workflowIntegrity.ok &&
    !summary.some((section) => section.missing.length > 0),
  sections: Object.fromEntries(
    summary.map((section) => [
      section.name,
      {
        present: section.present,
        total: section.total,
        missing: section.missing,
      },
    ])
  ),
  checks: {
    bootstrap: {
      ok: bootstrap.ok,
      status: bootstrap.status,
      stdout: bootstrapData?.ok ? "osborn-pa bootstrap ready" : bootstrap.stdout,
      stderr: bootstrap.stderr,
      details: bootstrapData?.missing ?? null,
    },
    contracts: {
      ok: contracts.ok,
      status: contracts.status,
      stdout: contracts.stdout,
      stderr: contracts.stderr,
    },
    "sync-policy": {
      ok: syncPolicy.ok,
      status: syncPolicy.status,
      stdout: syncPolicy.stdout,
      stderr: syncPolicy.stderr,
    },
    workflow: {
      ok: workflowIntegrity.ok,
      status: workflowIntegrity.status,
      stdout: workflowIntegrity.stdout,
      stderr: workflowIntegrity.stderr,
    },
  },
  recommended: [
    "npm run ci:governance",
    "npm run refresh:workspace",
    "npm run verify:workspace",
    "npm run test:all",
  ],
};

if (jsonMode) {
  console.log(JSON.stringify(status, null, 2));
} else {
  console.log("OSBORN PA workspace status");
  console.log("");

  for (const section of summary) {
    console.log(`${section.name}: ${section.present}/${section.total}`);
    if (section.missing.length > 0) {
      for (const item of section.missing) {
        console.log(`- missing ${item}`);
      }
    }
  }

  console.log("");
  console.log(`bootstrap: ${bootstrap.ok ? "ok" : `fail (${bootstrap.status})`}`);
  if (!bootstrap.ok && bootstrapData?.missing) {
    if (bootstrapData.missing.paths.length > 0) {
      console.log("missing paths:");
      for (const item of bootstrapData.missing.paths) console.log(`- ${item}`);
    }
    if (bootstrapData.missing.automation.length > 0) {
      console.log("missing automation assets:");
      for (const item of bootstrapData.missing.automation) console.log(`- ${item}`);
    }
    if (bootstrapData.missing.generated.length > 0) {
      console.log("missing generated artifacts:");
      for (const item of bootstrapData.missing.generated) console.log(`- ${item}`);
    }
  } else if (!bootstrap.ok && bootstrap.stdout) {
    console.log(bootstrap.stdout);
  }
  if (!bootstrap.ok && bootstrap.stderr) console.log(bootstrap.stderr);

  console.log(`contracts: ${contracts.ok ? "ok" : `fail (${contracts.status})`}`);
  if (!contracts.ok && contracts.stdout) console.log(contracts.stdout);
  if (!contracts.ok && contracts.stderr) console.log(contracts.stderr);

  console.log(`sync-policy: ${syncPolicy.ok ? "ok" : `fail (${syncPolicy.status})`}`);
  if (!syncPolicy.ok && syncPolicy.stdout) console.log(syncPolicy.stdout);
  if (!syncPolicy.ok && syncPolicy.stderr) console.log(syncPolicy.stderr);

  console.log(`workflow: ${workflowIntegrity.ok ? "ok" : `fail (${workflowIntegrity.status})`}`);
  if (!workflowIntegrity.ok && workflowIntegrity.stdout) console.log(workflowIntegrity.stdout);
  if (!workflowIntegrity.ok && workflowIntegrity.stderr) console.log(workflowIntegrity.stderr);

  console.log("");
  console.log("recommended:");
  console.log("- npm run ci:governance");
  console.log("- npm run refresh:workspace");
  console.log("- npm run verify:workspace");
  console.log("- npm run test:all");
}

if (!status.ok) {
  process.exitCode = 1;
}

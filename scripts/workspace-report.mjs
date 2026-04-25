import { readFile, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const workspace = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outputPath = resolve(workspace, "docs/migration/WORKSPACE_STATUS.md");
const outputJsonPath = resolve(workspace, "docs/migration/WORKSPACE_STATUS.json");
const checkMode = process.argv.includes("--check");

const result = spawnSync("node", ["scripts/workspace-status.mjs", "--json"], {
  cwd: workspace,
  encoding: "utf8",
});

if (result.status !== 0 && !(result.stdout || "").trim()) {
  console.error(result.stderr || "failed to build workspace status report");
  process.exit(result.status ?? 1);
}

const status = JSON.parse(result.stdout);

function renderMarkdown(currentStatus, generatedAt) {
  const lines = [
    "# Workspace Status",
    "",
    `生成时间：${generatedAt}`,
    `总体状态：${currentStatus.ok ? "ok" : "needs_attention"}`,
    "",
    "## Section Summary",
    "",
  ];

  for (const [name, section] of Object.entries(currentStatus.sections)) {
    lines.push(`- ${name}: ${section.present}/${section.total}`);
    for (const item of section.missing) {
      lines.push(`- missing ${item}`);
    }
  }

  lines.push("");
  lines.push("## Checks");
  lines.push("");

  for (const [name, check] of Object.entries(currentStatus.checks)) {
    lines.push(`- ${name}: ${check.ok ? "ok" : `fail (${check.status})`}`);
  }

  lines.push("");
  lines.push("## CI Entry");
  lines.push("");
  lines.push(`- workflow: \`${workspace}/.github/workflows/monorepo-health.yml\``);
  lines.push("- local guard: `npm run test:workflow-integrity`");

  lines.push("");
  lines.push("## Recommended");
  lines.push("");
  for (const command of currentStatus.recommended) {
    lines.push(`- \`${command}\``);
  }
  lines.push("");

  return `${lines.join("\n")}\n`;
}

const now = new Date().toISOString();

if (checkMode) {
  let existingMarkdown;
  let existingJson;

  try {
    existingMarkdown = await readFile(outputPath, "utf8");
    existingJson = await readFile(outputJsonPath, "utf8");
  } catch (error) {
    console.error("workspace status report files are missing");
    process.exit(1);
  }

  const timestampMatch = existingMarkdown.match(/^生成时间：(.+)$/m);
  const generatedAt = timestampMatch?.[1] ?? now;
  const expectedMarkdown = renderMarkdown(status, generatedAt);
  const expectedJson = `${JSON.stringify(status, null, 2)}\n`;

  if (existingMarkdown !== expectedMarkdown || existingJson !== expectedJson) {
    console.error("workspace status report is out of date");
    process.exit(1);
  }

  console.log("workspace status report is up to date");
} else {
  const markdown = renderMarkdown(status, now);
  const json = `${JSON.stringify(status, null, 2)}\n`;

  await writeFile(outputPath, markdown, "utf8");
  await writeFile(outputJsonPath, json, "utf8");

  console.log(`workspace status report written to ${outputPath}`);
  console.log(`workspace status json written to ${outputJsonPath}`);
}

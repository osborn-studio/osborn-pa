import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { syncAgentsUp } from "../scripts/sync-agents-up.mjs";

const scriptPath = fileURLToPath(new URL("../scripts/sync-agents-up.mjs", import.meta.url));
const tempDirs = [];

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "osborn-agent-sync-"));
  tempDirs.push(root);
  const agentsDir = join(root, "agents");
  const agentDir = join(agentsDir, "osborn");
  await mkdir(agentDir, { recursive: true });
  await writeFile(join(agentDir, "agents.md"), "---\nname: Osborn\nrole: core\n---\nIdentity\n");
  await writeFile(join(agentDir, "note.md"), "Knowledge\n");
  return { agentsDir, translationsDir: join(root, "translations") };
}

function fakeClient(errorFor = new Set()) {
  const rows = [];
  return {
    rows,
    from: vi.fn(() => ({
      upsert: vi.fn(async (row) => {
        rows.push(row);
        return errorFor.has(row.filename)
          ? { error: { message: "write denied" } }
          : { error: null };
      }),
    })),
  };
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("sync-agents-up service-role contract", () => {
  it("uses the service-role credential and exits non-zero after sync failures", async () => {
    const source = await readFile(scriptPath, "utf8");

    expect(source).toContain("getServiceSupabase");
    expect(source).not.toContain("SUPABASE_ANON_KEY");
    expect(source).toContain("process.exitCode = 1");
  });

  it("syncs every markdown file and returns an honest success count", async () => {
    const paths = await fixture();
    const client = fakeClient();
    const result = await syncAgentsUp({
      ...paths,
      supabase: client,
      log: { log: vi.fn(), error: vi.fn() },
    });

    expect(result).toEqual({ attemptedFiles: 2, totalFiles: 2 });
    expect(client.rows).toHaveLength(2);
    expect(client.rows.find((row) => row.filename === "note.md")).toMatchObject({
      agent_id: "osborn",
      agent_name: "Osborn",
      role: "core",
    });
  });

  it("continues the batch but rejects when any row fails", async () => {
    const paths = await fixture();
    const client = fakeClient(new Set(["agents.md"]));

    await expect(syncAgentsUp({
      ...paths,
      supabase: client,
      log: { log: vi.fn(), error: vi.fn() },
    })).rejects.toThrow("Agent sync failed: 1/2 writes failed");
    expect(client.rows).toHaveLength(2);
  });
});

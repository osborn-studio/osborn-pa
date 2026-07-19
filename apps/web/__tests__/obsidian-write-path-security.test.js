import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { resolveVaultWritePath } from "../app/api/obsidian-write/vault-path.js";

const scratch = [];

afterEach(async () => {
  await Promise.all(scratch.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function fixture() {
  const base = await mkdtemp(join(tmpdir(), "osborn-pa-vault-path-"));
  scratch.push(base);
  const vault = join(base, "vault");
  const outside = join(base, "vault-copy");
  await mkdir(vault);
  await mkdir(outside);
  return { vault, outside };
}

describe("resolveVaultWritePath", () => {
  it("accepts a normal relative note path", async () => {
    const { vault } = await fixture();
    await expect(resolveVaultWritePath(vault, "01-daily/2026-07-19.md"))
      .resolves.toBe(join(vault, "01-daily", "2026-07-19.md"));
  });

  it("rejects traversal into a same-prefix sibling", async () => {
    const { vault } = await fixture();
    await expect(resolveVaultWritePath(vault, "../vault-copy/secret.md"))
      .resolves.toBeNull();
  });

  it("rejects a symlinked parent that escapes the vault", async () => {
    const { vault, outside } = await fixture();
    await symlink(outside, join(vault, "escape"));
    await expect(resolveVaultWritePath(vault, "escape/secret.md"))
      .resolves.toBeNull();
  });
});

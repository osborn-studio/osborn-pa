import { lstat } from "node:fs/promises";
import { isAbsolute, parse, resolve } from "node:path";

// This is an operator attestation, not automatic proof of filesystem durability.
// Activation requires the host/caller inventory in CP1B-ROLLOUT.md.
export async function configuredWriterRoot(env = process.env) {
  const root = env.OBSIDIAN_VAULT_PATH;
  const privateToken = env.INTEGRATION_TOKEN?.trim();
  const publicTokens = [env.INBOX_TOKEN, env.NEXT_PUBLIC_INBOX_TOKEN];
  if (
    (!privateToken && !env.OWNER_USER_ID?.trim()) ||
    env.VERCEL || env.OBSIDIAN_WRITER_HOST !== "local-persistent" ||
    !root || !isAbsolute(root) || root.includes("\0") ||
    resolve(root) === parse(root).root ||
    (privateToken && publicTokens.some((token) => token?.trim() === privateToken))
  ) return null;
  try {
    // Do not manufacture a root on a transient/misconfigured host, or follow
    // a root symlink. Readiness does not certify concurrent-write safety.
    const normalizedRoot = resolve(root);
    const stat = await lstat(normalizedRoot);
    return stat.isDirectory() && !stat.isSymbolicLink() ? normalizedRoot : null;
  } catch {
    return null;
  }
}

// Lexical boundary for legacy trusted-local writers. Not symlink/race isolation:
// canonical materialization uses the separate directory-fd/no-follow worker.
import { isAbsolute, parse, relative, resolve, sep } from "node:path";

export function resolveLegacyVaultFile(vaultRoot, ...parts) {
  const invalid = () => Object.assign(new Error("VAULT_PATH_INVALID"), { code: "VAULT_PATH_INVALID" });
  if (typeof vaultRoot !== "string" || !vaultRoot || !parts.length) throw invalid();
  if (parts.some(p => typeof p !== "string" || !p || isAbsolute(p) || /[\\\x00-\x1f\x7f]/.test(p))) throw invalid();
  const root = resolve(vaultRoot);
  if (root === parse(root).root) throw invalid();
  const file = resolve(root, ...parts);
  const inside = relative(root, file);
  if (!inside || inside === ".." || inside.startsWith(".." + sep) || isAbsolute(inside)) throw invalid();
  return file;
}

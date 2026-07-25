import { lstat, realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

function isContained(root, candidate) {
  const rel = relative(root, candidate);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
}

async function existingRealPath(path) {
  try {
    await lstat(path);
    return await realpath(path);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Resolve a caller-provided relative note path without allowing lexical or
 * symlink traversal outside the configured Vault root.
 *
 * The root must already exist. The destination itself may be new; in that
 * case the closest existing ancestor is resolved to detect symlink escapes.
 */
export async function resolveVaultWritePath(rootPath, requestedPath) {
  if (
    typeof rootPath !== "string" ||
    typeof requestedPath !== "string" ||
    requestedPath.length === 0 ||
    requestedPath.includes("\0") ||
    isAbsolute(requestedPath)
  ) {
    return null;
  }

  const logicalRoot = resolve(rootPath);
  const candidate = resolve(logicalRoot, requestedPath);
  if (!isContained(logicalRoot, candidate)) return null;

  const realRoot = await existingRealPath(logicalRoot);
  if (!realRoot) return null;

  try {
    const targetStat = await lstat(candidate);
    if (targetStat.isSymbolicLink()) return null;
    const realTarget = await realpath(candidate);
    return isContained(realRoot, realTarget) ? candidate : null;
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }

  let ancestor = dirname(candidate);
  while (isContained(logicalRoot, ancestor)) {
    const realAncestor = await existingRealPath(ancestor);
    if (realAncestor) {
      return isContained(realRoot, realAncestor) ? candidate : null;
    }
    if (ancestor === logicalRoot) break;
    ancestor = dirname(ancestor);
  }

  return null;
}

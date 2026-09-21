// A local operational retirement guard, NOT the database writer fence.
// Older binaries and already running work require explicit stop/drain before cutover.
import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

export function legacyKnowledgeConsumerState({
  env = process.env,
  retirementFile,
  getHome = homedir,
  stat = lstatSync,
} = {}) {
  const mode = env.KNOWLEDGE_LEGACY_CONSUMER_MODE;
  if (mode !== undefined && mode !== "legacy" && mode !== "retired") {
    return { active: false, code: "LEGACY_KNOWLEDGE_CONFIGURATION_ERROR" };
  }
  if (mode === "retired") return { active: false, code: "LEGACY_KNOWLEDGE_RETIRED" };
  let marker = retirementFile;
  if (marker === undefined) {
    try {
      const home = getHome();
      if (typeof home !== "string" || !isAbsolute(home)) throw new Error("INVALID_HOME");
      marker = join(home, ".config", "osborn-pa", "legacy-knowledge-consumers.retired");
    } catch {
      // ENOENT from home lookup is NOT proof that the marker is absent.
      return { active: false, code: "LEGACY_KNOWLEDGE_CONFIGURATION_ERROR" };
    }
  }
  try {
    // Any directory entry (including a symlink) retires. Never follow/read it.
    stat(marker);
    return { active: false, code: "LEGACY_KNOWLEDGE_RETIRED" };
  } catch (error) {
    if (error?.code !== "ENOENT") {
      return { active: false, code: "LEGACY_KNOWLEDGE_CONFIGURATION_ERROR" };
    }
  }
  return { active: true, code: "LEGACY_KNOWLEDGE_ACTIVE" };
}

export function assertLegacyKnowledgeConsumerActive(options) {
  const state = legacyKnowledgeConsumerState(options);
  if (!state.active) {
    const error = new Error(state.code);
    error.code = state.code;
    throw error;
  }
  return state;
}

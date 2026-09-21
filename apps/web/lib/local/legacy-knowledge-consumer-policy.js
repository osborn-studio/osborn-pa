// A local operational retirement guard, NOT the database writer fence.
// Older binaries and already running work require explicit stop/drain before cutover.
import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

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
  try {
    // Any directory entry (including a symlink) retires. Never follow/read it.
    const marker = retirementFile ?? join(getHome(), ".config", "osborn-pa", "legacy-knowledge-consumers.retired");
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

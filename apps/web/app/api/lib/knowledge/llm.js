// app/api/lib/knowledge/llm.js — thin re-export (blueprint v2 PR7).
// The single provider chain lives in ../llm.js; this file survives only
// so the knowledge pipeline's existing imports keep working. New code
// should import from "../llm.js" directly.
export { chatCompletion } from "../llm.js";

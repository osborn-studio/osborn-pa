#!/usr/bin/env node
// extract-article.mjs — RETIRED (knowledge loop item 6).
// It wrote saved_urls directly, outside the canonical capture path, which the legacy write
// fence refuses. Capture through /api/knowledge-save instead. The former implementation is in
// git history (and archive/github-mirrors/tidecalendar-web/scripts/extract-article.mjs).
console.error(JSON.stringify({ ok: false, code: "KNOWLEDGE_LEGACY_WRITER_RETIRED", use: "/api/knowledge-save" }));
process.exitCode = 2;

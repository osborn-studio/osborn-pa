# Documentation hygiene / 文档整理

Scope: repository documentation only. English and Chinese root READMEs replace the outdated bootstrap introduction; the original is retained in `docs/migration/BOOTSTRAP_README.md`. Added a bilingual documentation index and a complete Markdown catalog; refreshed product and developer-workflow entrypoints.

范围：仅整理仓库文档。中英文入口替换过时的 bootstrap 介绍；旧文保留为历史。补充双语文档索引与完整目录，更新产品和开发工作流入口。

## osstack result

- `loop-doctor.sh`: environment usable; existing instruction-file changes detected.
- `osstack neat --all --format json`: complete scan, 0 errors, 3 warnings before cleanup.
- All 3 warnings concern managed session narrative in an already-modified `AGENTS.md`. That pre-existing change is preserved; warnings are not suppressed.
- `osstack neat fix --from <report> --json`: preview rejected both the CLI envelope and extracted raw report as invalid. No automatic patch was applied. Documentation edits were performed directly.
- Final `osstack neat --all --format json`: complete, 0 skipped files, 0 errors, 3 unchanged warnings.
- Checked 162 local Markdown link targets in the bilingual root READMEs, documentation index, catalog and product entrypoint; all exist.
- `git diff --check`: passed. No business tests rerun for this documentation-only change. Mechanical neat coverage does not establish semantic correctness or production readiness.

3条警告均属于已有未提交修改中的 `AGENTS.md` 会话叙述；保留原状且不屏蔽。fix 预览存在报告格式兼容错误，因此没有自动补丁。未修改业务代码或生产服务。

## PR #50 conflict resolution

Merged main at `7842425`, retaining its current release snapshot, account runbook, contributing guide and knowledge operations entrypoints in both languages. Added the catalog and stage handoff links without replacing that guidance; regenerated the catalog against the combined tree.

Post-merge validation: 242 local Markdown link targets exist; `git diff --cached --check` passes; neat completes with 0 errors, 0 warnings and 0 skipped files. Main already contains the instruction cleanup, so the earlier local-workspace warnings are historical, not the current PR result. Conflict resolution was performed in an isolated worktree to preserve the original workspace's uncommitted changes.

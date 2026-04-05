#!/usr/bin/env bash
set -euo pipefail

ROOT="/Users/osborn/Developer/ClaudeCode/01_active"
TARGET="${ROOT}/osborn-pa"
MODE="${1:-packages}"
REFRESH_GENERATED="${REFRESH_GENERATED:-1}"
ALLOW_TARGET_OVERWRITE="${ALLOW_TARGET_OVERWRITE:-0}"

sync_dir() {
  local src="$1"
  local dest="$2"
  mkdir -p "$dest"
  rsync -a --delete \
    --exclude ".git" \
    --exclude "node_modules" \
    --exclude ".env" \
    --exclude ".env.*" \
    --exclude ".next" \
    --exclude "dist" \
    --exclude "build" \
    --exclude ".venv" \
    --exclude "__pycache__" \
    "$src"/ "$dest"/
}

sync_packages() {
  sync_dir "${ROOT}/packages/domain" "${TARGET}/packages/domain"
  sync_dir "${ROOT}/packages/sdk" "${TARGET}/packages/sdk"
}

sync_web() {
  sync_dir "${ROOT}/tidecalendar-web" "${TARGET}/apps/web"
}

sync_bot() {
  sync_dir "${ROOT}/tidecalendar-bot" "${TARGET}/apps/bot-telegram"
}

sync_clipper() {
  sync_dir "${ROOT}/osborn-clipper" "${TARGET}/apps/clipper-chrome"
  sync_dir "${ROOT}/osborn-clipper-safari" "${TARGET}/apps/clipper-safari"
}

sync_archive() {
  sync_dir "${ROOT}/tidecalendar-skill" "${TARGET}/archive/skill-prototype"
  sync_dir "${ROOT}/_github_mirrors" "${TARGET}/archive/github-mirrors"
}

refresh_generated_artifacts() {
  if [[ "$REFRESH_GENERATED" != "1" ]]; then
    echo "skipping generated artifact refresh (REFRESH_GENERATED=${REFRESH_GENERATED})"
    return
  fi

  echo "refreshing generated artifacts..."
  (
    cd "$TARGET"
    node scripts/export-domain-artifacts.mjs
  )
}

require_target_overwrite_opt_in() {
  if [[ "$ALLOW_TARGET_OVERWRITE" == "1" ]]; then
    return
  fi

  cat >&2 <<EOF
refusing to sync mode "${MODE}" without explicit overwrite opt-in.

reason:
- osborn-pa now contains target-only monorepo adaptations
- direct rsync from legacy may overwrite workspace-specific changes

safe modes:
- archive

if you really want a full overwrite sync for this mode, rerun with:
ALLOW_TARGET_OVERWRITE=1 bash scripts/sync-legacy-into-monorepo.sh ${MODE}
EOF
  exit 2
}

should_refresh_generated=0

case "$MODE" in
  packages)
    require_target_overwrite_opt_in
    sync_packages
    should_refresh_generated=1
    ;;
  web)
    require_target_overwrite_opt_in
    sync_web
    ;;
  bot)
    require_target_overwrite_opt_in
    sync_bot
    should_refresh_generated=1
    ;;
  clipper)
    require_target_overwrite_opt_in
    sync_clipper
    should_refresh_generated=1
    ;;
  archive)
    sync_archive
    ;;
  all)
    require_target_overwrite_opt_in
    sync_packages
    sync_web
    sync_bot
    sync_clipper
    sync_archive
    should_refresh_generated=1
    ;;
  *)
    echo "usage: $0 [packages|web|bot|clipper|archive|all]" >&2
    exit 1
    ;;
esac

if [[ "$should_refresh_generated" == "1" ]]; then
  refresh_generated_artifacts
fi

echo "legacy sources synced into osborn-pa bootstrap workspace (${MODE})"

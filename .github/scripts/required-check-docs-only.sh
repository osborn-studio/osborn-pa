#!/usr/bin/env bash
# Companion to required-checks-docs-only.yml.
# Exit 0 when none of the pull request's changed files belong to the real workflow (its `paths` list, given as
# REAL_PATHS: directory prefixes end with "/", files are exact). Otherwise wait for the real workflow's run on
# HEAD_SHA and exit with its conclusion, so this job can never report green while the real suite is red.
set -euo pipefail
: "${REAL_WORKFLOW:?}" "${REAL_PATHS:?}" "${HEAD_SHA:?}" "${BASE_SHA:?}" "${GH_TOKEN:?}"

changed=$(git diff --name-only "$BASE_SHA...$HEAD_SHA")
matches=()
for f in $changed; do
  for p in $REAL_PATHS; do
    case "$p" in
      */) [[ "$f" == "$p"* ]] && matches+=("$f") ;;
      *)  [[ "$f" == "$p" ]] && matches+=("$f") ;;
    esac
  done
done

if [ ${#matches[@]} -eq 0 ]; then
  echo "No changed file belongs to \"$REAL_WORKFLOW\" (docs-only change); nothing to validate here."
  exit 0
fi

echo "Changed files belong to \"$REAL_WORKFLOW\": ${matches[*]}"
echo "Waiting for that workflow's run on $HEAD_SHA and mirroring its conclusion."
deadline=$(( $(date +%s) + 55 * 60 ))
while :; do
  run=$(gh run list --repo "$GITHUB_REPOSITORY" --workflow "$REAL_WORKFLOW" --commit "$HEAD_SHA" --event pull_request \
          --json databaseId,status,conclusion --limit 1 --jq '.[0] // empty')
  if [ -n "$run" ]; then
    status=$(jq -r .status <<<"$run"); conclusion=$(jq -r .conclusion <<<"$run")
    if [ "$status" = "completed" ]; then
      echo "Real run $(jq -r .databaseId <<<"$run") completed: $conclusion"
      [ "$conclusion" = "success" ] && exit 0
      echo "::error::\"$REAL_WORKFLOW\" concluded $conclusion on this commit; see that run."
      exit 1
    fi
  fi
  if [ "$(date +%s)" -ge "$deadline" ]; then
    echo "::error::Timed out waiting for \"$REAL_WORKFLOW\" on $HEAD_SHA."
    exit 1
  fi
  sleep 60
done

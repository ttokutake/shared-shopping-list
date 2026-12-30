#!/usr/bin/env bash
set -euo pipefail

test "$GITHUB_REPOSITORY" = ttokutake/shared-shopping-list
test "$GITHUB_REPOSITORY_ID" = 1515280454
test "$GITHUB_EVENT_NAME" = push
test "$GITHUB_REF" = refs/heads/main
test "$GITHUB_REF_PROTECTED" = true
test "$GITHUB_RUN_ATTEMPT" = 1
test "${RUNNER_DEBUG:-}" != 1
test "$GITHUB_WORKFLOW_REF" = "$GITHUB_REPOSITORY/.github/workflows/ci.yml@$GITHUB_REF"
test "$GITHUB_WORKFLOW_SHA" = "$GITHUB_SHA"
[[ "$GITHUB_SHA" =~ ^[0-9a-f]{64}$ ]]
test "$(git rev-parse --show-object-format)" = sha256
test "$(git rev-parse HEAD)" = "$GITHUB_SHA"

repo="repos/$GITHUB_REPOSITORY"
runs="$repo/actions/runs?branch=main&event=dynamic&head_sha=$GITHUB_SHA"
for attempt in {1..60}; do
  result=$(gh api "$runs" | jq -er --arg sha "$GITHUB_SHA" '
    [.workflow_runs[] | select(.path == "dynamic/github-code-scanning/codeql" and .name == "Push on main")] |
    if length == 0 then "waiting"
    elif length == 1 then
      .[0] |
      if .head_sha == $sha and .head_branch == "main" and .event == "dynamic" and .run_attempt == 1
      then .conclusion // "waiting" else "unexpected" end
    else "ambiguous" end')
  case "$result" in
    success) break ;;
    waiting) sleep 10 ;;
    *) exit 1 ;;
  esac
done
test "$result" = success
# Reject a second publisher (Cloudflare Workers and Pages GitHub App).
test "$(gh api "$repo/commits/$GITHUB_SHA/check-runs?app_id=85455&filter=all" --jq .total_count)" = 0
test "$(gh api "$repo/commits/main" --jq .sha)" = "$GITHUB_SHA"
echo "sha=$GITHUB_SHA" >> "$GITHUB_OUTPUT"

#!/usr/bin/env bash
set -euo pipefail
# No credentials or network. Both executables are in-process shell fixtures.
git() {
  case "$*" in
    "rev-parse HEAD") echo "$GITHUB_SHA" ;;
    "rev-parse --show-object-format") echo sha256 ;;
    *) return 1 ;;
  esac
}
gh() {
  case "$2" in
    */actions/runs\?branch=main\&event=dynamic\&head_sha="$GITHUB_SHA")
      if [ "$count" = 2 ]; then extra=',{"path":"dynamic/github-code-scanning/codeql","name":"Push on main"}'; else extra=""; fi
      printf '{"workflow_runs":[{"path":"dynamic/github-code-scanning/codeql","name":"Push on main","head_sha":"%s","event":"dynamic","head_branch":"main","run_attempt":%s,"conclusion":"%s"}%s]}\n' \
        "$run_sha" "$attempt_no" "$result_code" "$extra" ;;
    */check-runs\?app_id=85455\&filter=all) echo "$builds" ;;
    */commits/main) echo "$main" ;;
    *) return 1 ;;
  esac
}
export -f git gh
export GITHUB_REPOSITORY=ttokutake/shared-shopping-list GITHUB_REPOSITORY_ID=1515280454
export GITHUB_REF=refs/heads/main GITHUB_EVENT_NAME=push GITHUB_REF_PROTECTED=true
export GITHUB_RUN_ATTEMPT=1 GITHUB_WORKFLOW_REF="$GITHUB_REPOSITORY/.github/workflows/ci.yml@$GITHUB_REF"
export GITHUB_SHA=$(printf 'a%.0s' {1..64})
export GITHUB_WORKFLOW_SHA="$GITHUB_SHA" RUNNER_DEBUG=0
export run_sha="$GITHUB_SHA" count=1 attempt_no=1 result_code=success builds=0 main="$GITHUB_SHA"
export GITHUB_OUTPUT=$(mktemp)
trap 'rm -f "$GITHUB_OUTPUT"' EXIT
bash infra/check-main.sh
test "$(cat "$GITHUB_OUTPUT")" = "sha=$GITHUB_SHA"
for failure in run_sha=other main=other builds=1 result_code=failure count=2 attempt_no=2 GITHUB_RUN_ATTEMPT=2 GITHUB_REF=other GITHUB_EVENT_NAME=pull_request GITHUB_REF_PROTECTED=false; do
  : > "$GITHUB_OUTPUT"
  if env "$failure" bash infra/check-main.sh; then exit 1; fi
  test ! -s "$GITHUB_OUTPUT"
done

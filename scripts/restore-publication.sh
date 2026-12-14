#!/usr/bin/env bash
# A previous successful production receipt is a hint for CDN sampling only.
# Fresh R2 metadata verification is unconditional.
set -euo pipefail
out="$RUNNER_TEMP/previous-publication"
repo="tsilva/scummweb"
run=$(gh api "repos/$repo/actions/workflows/production-delivery.yml/runs?branch=main&status=success&per_page=5" \
  --jq '[.workflow_runs[] | select(.head_repository.full_name == "tsilva/scummweb" and
    .repository.full_name == "tsilva/scummweb" and .head_branch == "main" and
    .path == ".github/workflows/production-delivery.yml" and .conclusion == "success" and
    (.event == "workflow_run" or .event == "workflow_dispatch"))] | first | .id // empty')
[[ "$run" =~ ^[0-9]+$ && "$run" != "$GITHUB_RUN_ID" ]] || exit 1
name=$(gh api "repos/$repo/actions/runs/$run/artifacts?per_page=100" \
  --jq '[.artifacts[] | select(.expired == false and (.name | startswith("verified-publication-v1-"))) | .name]
    | select(length == 1) | first')
[[ "$name" =~ ^verified-publication-v1-([0-9a-f]{64})$ ]] || exit 1
digest="${BASH_REMATCH[1]}"
gh run download "$run" --repo "$repo" --name "$name" --dir "$out"
test -f "$out/publication.json" && test ! -L "$out/publication.json"
echo "$digest  $out/publication.json" | sha256sum --check --status

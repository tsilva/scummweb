#!/usr/bin/env bash
# Keep the same file set as pnpm test. Each file runs in exactly one job.
set -euo pipefail

case "${1:-}" in
  source) ;;
  built) export SCUMMWEB_TEST_PREPARED_CARDS=1 ;;
  *) echo "Usage: bash scripts/ci-tests.sh source|built" >&2; exit 2 ;;
esac

files=()
for file in test/*.test.mjs; do
  case "${file##*/}" in
    # Tests that read the managed runtime, generated metadata or public cards.
    continue-saves.*|game-exit.*|keyboard-runtime.*|runtime-*|scummvm-filesystem.*|\
    scummvm-shell-*|seo.*|skip-intro-config.*|social-cards.*) group=built ;;
    *) group=source ;;
  esac
  if [[ "$group" == "$1" ]]; then files+=("$file"); fi
done

# An empty array would cause Node to discover unrelated tests.
(( ${#files[@]} > 0 )) || exit 1
exec node --test "${files[@]}"

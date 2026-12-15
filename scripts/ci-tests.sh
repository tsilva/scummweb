#!/usr/bin/env bash
# Keep the same file set as pnpm test. Each file runs in exactly one job.
set -euo pipefail

case "${1:-}" in
  source) ;;
  built) export SCUMMWEB_TEST_PREPARED_CARDS=1 ;;
  *) echo "Usage: bash scripts/ci-tests.sh source|built" >&2; exit 2 ;;
esac

if [[ "${GITHUB_REF:-}" == refs/heads/codex/scummweb-ci-bench-20261215 ]]; then
  echo "CI variant $CI_VARIANT, suite $1, available CPUs $(nproc)"
fi
files=()
for file in test/*.test.mjs; do
  case "${file##*/}" in
    # Tests that read the managed runtime, generated metadata or public cards.
    continue-saves.*|game-exit.*|keyboard-runtime.*|runtime-*|scummvm-filesystem.*|\
    scummvm-shell-*|seo.*|skip-intro-config.*|social-cards.*) group=built ;;
    # Balance the longer source tests across both runners on main. Review
    # builds still compile here, so leave those tests on their source runner.
    castle-master-character.*|dropbox-sync.*|full-throttle-speech.*|game-publishing.*|\
    local-game-archive.*|recursive-game-detection.*|scummvm-transfer.*)
      group=source
      if [[ "${GITHUB_EVENT_NAME:-}" == push && "${GITHUB_REF:-}" == refs/heads/main ]] ||
         [[ "${GITHUB_REF:-}" == refs/heads/codex/scummweb-ci-bench-20261215 ]]; then
        group=built
        if [[ "${CI_VARIANT:-}" == move && "$file" == test/game-publishing.test.mjs ]]; then
          group=source
        fi
      fi ;;
    *) group=source ;;
  esac
  if [[ "$group" == "$1" ]]; then files+=("$file"); fi
done

# An empty array would cause Node to discover unrelated tests.
(( ${#files[@]} > 0 )) || exit 1
if [[ "${CI_VARIANT:-}" == limit && "$1" == source ]]; then
  exec node --test --test-concurrency=2 "${files[@]}"
fi
exec node --test "${files[@]}"

#!/usr/bin/env bash
# Keep each task on the staging runner. Only its exit status crosses steps.
set -euo pipefail

case "$1" in
  start|start-base)
    state=$(mktemp -d "$RUNNER_TEMP/scummweb-pnpm.XXXXXXXX")
    echo "directory=$state" >> "$GITHUB_OUTPUT"
    (
      result=0
      if [[ "$1" == start-base ]]; then
        timeout -k 10 300 pnpm run prepare:base || result=$?
      else
        timeout -k 10 300 bash -euo pipefail -c '
          corepack enable pnpm
          corepack prepare pnpm@10.27.0 --activate
          pnpm install --frozen-lockfile --ignore-scripts
        ' || result=$?
      fi
      echo "$result" > "$state/pending"
      mv "$state/pending" "$state/status"
    ) </dev/null >/dev/null 2>&1 &
    ;;
  collect|collect-base)
    title="dependency installation"
    if [[ "$1" == collect-base ]]; then title="base asset preparation"; fi
    state=${DEPENDENCY_DIR:?}
    [[ "$state" == "$RUNNER_TEMP"/scummweb-pnpm.???????? && -d "$state" && ! -L "$state" ]]
    until [[ -f "$state/status" ]]; do
      if (( SECONDS >= 320 )); then echo "::error::$title timed out"; exit 1; fi
      sleep 0.2
    done
    read -r result < "$state/status"
    if [[ "$result" != 0 ]]; then
      echo "::error::$title failed (exit $result)"
      exit 1
    fi
    echo "Verified $title. Wait after setup ${SECONDS}s."
    ;;
  *) exit 2 ;;
esac

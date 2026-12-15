#!/usr/bin/env bash
# Keep the pnpm job on the staging runner. Only its exit status crosses steps.
set -euo pipefail

case "$1" in
  start)
    state=$(mktemp -d "$RUNNER_TEMP/scummweb-pnpm.XXXXXXXX")
    echo "directory=$state" >> "$GITHUB_OUTPUT"
    (
      result=0
      timeout -k 10 300 bash -euo pipefail -c '
        corepack enable pnpm
        corepack prepare pnpm@10.27.0 --activate
        pnpm install --frozen-lockfile --ignore-scripts
      ' || result=$?
      echo "$result" > "$state/pending"
      mv "$state/pending" "$state/status"
    ) </dev/null >/dev/null 2>&1 &
    ;;
  collect)
    state=${DEPENDENCY_DIR:?}
    [[ "$state" == "$RUNNER_TEMP"/scummweb-pnpm.???????? && -d "$state" && ! -L "$state" ]]
    until [[ -f "$state/status" ]]; do
      if (( SECONDS >= 320 )); then echo "::error::Dependency installation timed out"; exit 1; fi
      sleep 0.2
    done
    read -r result < "$state/status"
    if [[ "$result" != 0 ]]; then
      echo "::error::Frozen pnpm installation failed (exit $result)"
      exit 1
    fi
    echo "Verified dependency installation. Wait after setup ${SECONDS}s."
    ;;
  *) exit 2 ;;
esac

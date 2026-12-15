#!/usr/bin/env bash
# The digest covers Linux x64 package contents, executable bits and symlinks.
set -euo pipefail
version=65.4.0
expected=d32bb7cd43356e37d1a9612f8b1485c4a06637902421f82a1327cad426ab71e3
cached="$RUNNER_TEMP/verified-vercel-cli"
verify() {
  [[ -d "$1" && ! -L "$1" && -d "$1/node_modules" && ! -L "$1/node_modules" ]] || return 1
  local actual
  actual=$(node .github/staging/cli-tree.mjs "$1/node_modules") || return 1
  [[ "$actual" == "$expected" ]]
}

if verify "$cached"; then
  echo "Verified installed Vercel CLI $version from cache"
  cli=$cached
else
  # Never install over an unverified restore. A fresh install uses the normal
  # package-age policy even when npm has resolved newer transitive dependencies.
  cli=$(mktemp -d "$RUNNER_TEMP/vercel-cli.XXXXXXXX")
  npm install --prefix "$cli" --prefer-offline --no-fund --no-audit --no-save \
    --ignore-scripts --min-release-age=1 "vercel@$version"
  unlink "$cli/node_modules/.package-lock.json"
  if verify "$cli" && [[ ! -e "$cached" && ! -L "$cached" ]]; then
    mv "$cli" "$cached"
    cli=$cached
    echo "save=true" >> "$GITHUB_OUTPUT"
  else
    echo "::warning::Using a fresh CLI installation without caching it. Check the reviewed tree digest."
  fi
fi
test -x "$cli/node_modules/.bin/vercel"
echo "$cli/node_modules/.bin" >> "$GITHUB_PATH"

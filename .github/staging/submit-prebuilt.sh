#!/usr/bin/env bash
# One runner, one submission. Only a checked deployment identity crosses steps.
set -euo pipefail
umask 077

submit() {
  local result url id
  local args=(deploy --prebuilt --prod --skip-domain --no-wait --archive=tgz --yes --non-interactive)
  if [[ -n "$PUBLIC_MANIFEST" ]]; then args+=(--meta "scummwebPublicManifest=$PUBLIC_MANIFEST"); fi
  # The background caller checks this function explicitly. Bash disables
  # automatic exit-on-error inside a conditional, so propagate each failure.
  result=$(timeout -k 10 240 vercel "${args[@]}" \
    --meta "scummwebRuntimeManifest=$runtime" \
    --meta "scummwebBuildCommit=$GITHUB_SHA" --meta "scummwebBuildRun=$GITHUB_RUN_ID" \
    --meta "prebuiltCommit=$GITHUB_SHA" --meta "prebuiltRun=$GITHUB_RUN_ID" \
    --meta "prebuiltRunAttempt=$GITHUB_RUN_ATTEMPT" --meta "prebuiltAttempt=$GITHUB_RUN_ATTEMPT") || {
      printf '%s\n' "$?" > "$directory/exit-code"
      return 1
    }
  url=$(jq -er 'select(.status == "ok") | .deployment.url' <<< "$result") || return 1
  id=$(jq -er 'select(.status == "ok") | .deployment.id' <<< "$result") || return 1
  [[ "$url" =~ ^https://scummweb-[a-z0-9-]+-tsilvas-projects\.vercel\.app$ ]] || return 1
  [[ "$id" =~ ^dpl_[A-Za-z0-9]+$ ]] || return 1
  printf '%s\t%s\t%s\t%s\n' "$url" "$id" "$runtime" "$SECONDS" > "$directory/pending" || return 1
  mv "$directory/pending" "$directory/ready"
}

case "$1" in
  start)
    test -n "$VERCEL_TOKEN"
    [[ -z "$PUBLIC_MANIFEST" || "$PUBLIC_MANIFEST" =~ ^[a-f0-9]{64}$ ]]
    runtime=$(jq -er '.manifestSha256 | select(test("^[a-f0-9]{64}$"))' .vercel/output/static/runtime-storage.json)
    directory=$(mktemp -d "$RUNNER_TEMP/scummweb-submit.XXXXXXXX")
    echo "directory=$directory" >> "$GITHUB_OUTPUT"
    # Close all step streams. The runner retains its normal job cancellation tracking.
    (submit || touch "$directory/failed") </dev/null >/dev/null 2>&1 &
    ;;
  collect)
    directory=${SUBMISSION_DIR:?}
    [[ "$directory" == "$RUNNER_TEMP"/scummweb-submit.???????? && -d "$directory" && ! -L "$directory" ]]
    until [[ -f "$directory/ready" ]]; do
      if [[ -f "$directory/failed" ]]; then
        reason="invalid deployment response or handoff"
        if [[ -f "$directory/exit-code" ]]; then
          read -r code < "$directory/exit-code"
          if [[ "$code" =~ ^[0-9]+$ ]]; then reason="CLI exit $code"; fi
        fi
        echo "::error::Vercel submission failed ($reason)." >&2
        exit 1
      fi
      if (( SECONDS >= 260 )); then
        echo "::error::Timed out waiting for Vercel submission." >&2
        exit 1
      fi
      sleep 0.2
    done
    IFS=$'\t' read -r url id runtime duration < "$directory/ready"
    [[ "$url" =~ ^https://scummweb-[a-z0-9-]+-tsilvas-projects\.vercel\.app$ ]]
    [[ "$id" =~ ^dpl_[A-Za-z0-9]+$ && "$runtime" =~ ^[a-f0-9]{64}$ && "$duration" =~ ^[0-9]+$ ]]
    if [[ "$PROMOTE" == true && ! "$SENTRY_ARTIFACT" =~ ^[1-9][0-9]*$ ]] ||
       [[ -n "$PUBLIC_MANIFEST" && ! "$PUBLIC_ARTIFACT" =~ ^[1-9][0-9]*$ ]]; then
      echo "::error::Missing required GitHub artifact receipt." >&2
      exit 1
    fi
    printf 'url=%s\nid=%s\nruntime=%s\n' "$url" "$id" "$runtime" >> "$GITHUB_OUTPUT"
    printf 'Submitted prebuilt deployment for %s in %ss. Wait after uploads %ss.\n\n%s\n' \
      "$GITHUB_SHA" "$duration" "$SECONDS" "$url" | tee -a "$GITHUB_STEP_SUMMARY"
    ;;
  *) exit 2 ;;
esac

# Publish a ScummVM runtime to R2

Use the [runtime storage contract](../../../../docs/production-delivery.md#runtime-storage)
and `$private-skills_production-delivery`. Run commands from the repository root.
Keep the verified local snapshot separate from the Linux export. Use a fresh
ignored evidence directory for `WORK`. Set `COMMIT` to the full source SHA.

```sh
BUNDLE="$WORK/linux"
CHECK=.agents/skills/scummweb_build-release/scripts/runtime-check.mjs
```

## Decide whether publication is needed

1. Before a source push, compare the staged non-shell inputs with the published
   base in [prepare-scummvm](../../../../.github/actions/prepare-scummvm/action.yml)
   using the fingerprint procedure below. A matching base and available pinned
   cache allow shell-only reuse even when a local build differs. A changed
   base or cache miss can cause a full Linux rebuild. Never predict the final
   upload set from native patch names, a local build or the number of plugins.
2. Look for an existing [CI](../../../../.github/workflows/ci.yml) run for the
   intended full SHA on `tsilva/scummweb` (1194484994). Reuse it for recovery.
   Only a trusted push to `main` exports a changed runtime. If needed, make the
   authorized source push through the release skill and monitor its exact CI
   and delivery runs. Do not repeat a successful push to obtain an export.
3. Require successful CI, including generated asset tests. Check the export
   step and artifact for the same attempt. An explicitly skipped upload after
   a successful comparison with a matching receipt is the normal single-push
   path. Continue normal delivery. An expired, failed or unexpected missing
   export is not proof of a match. Recover the exact trusted build or arrange
   a fresh authorized main CI run before publishing.
4. On a delivery failure, inspect **publish / stage / build** and the first
   failing step in the exact attempt. A cache probe, handoff or purge error
   may be secondary. For a receipt mismatch, confirm the runtime assertion,
   actual build digest and absence of promotion. Retrying the same delivery
   cannot update its receipt. Preserve other failures for separate diagnosis.
   For push-only work, report the blocked release, CI artifact and expiry.

## Verify the Linux export

Record the run ID, attempt, full SHA, artifact ID, size and GitHub SHA-256
digest. Match `scummvm-runtime-<full-sha>-<attempt>` exactly. Retention is
three days. Download into an empty directory and verify the original ZIP
before extraction. Use the digest's hex portion for `ZIP_SHA256`.

```sh
gh run view "$RUN_ID" --repo tsilva/scummweb --json workflowName,headBranch,headSha,event,attempt,conclusion
gh api "repos/tsilva/scummweb/actions/runs/$RUN_ID/artifacts" --paginate \
  --jq '.artifacts[] | {name,id,digest,size_in_bytes,expired}'
```

```sh
set -e
mkdir "$BUNDLE"
gh api "repos/tsilva/scummweb/actions/artifacts/$ARTIFACT_ID/zip" > "$WORK/export.zip"
printf '%s  %s\n' "$ZIP_SHA256" "$WORK/export.zip" | shasum -a 256 -c -
unzip -q "$WORK/export.zip" -d "$BUNDLE"
node "$CHECK" plan "$BUNDLE"
```

Apply the [snapshot provenance checks](../SKILL.md#preserve-verified-runtimes)
to the Linux bytes against the exact source commit. Verify the source ZIP's
build inputs and `runtime-sha256.json`, toolchain pins and catalog. The helper
validates managed files and uses the same ordered `runtimePlan` and receipt
comparison as packaging. Match the manifest digest, count and bytes to the
actual build in the assertion when available. Resolve any discrepancy first.

## Publish only missing objects

- Confirm authorization for runtime publication and the intended Cloudflare
  account, `scummvm-games` bucket, `runtime/` prefix and public origin
  `https://games.scummweb.tsilva.eu`. Use the signed-in Cloudflare R2 dashboard
  in Brave under the browser policy. The artwork and game ZIP signers and the
  automated site asset publisher have different scopes. Never borrow credentials
  or broaden a route. Stop if authorized access is unavailable.
- `newToReceipt` is a comparison with the last publication. Older releases or
  partial uploads can already have those keys. Compare every planned key with
  the bucket inventory, including all pages or exact prefix searches. Use
  `runtimePlan(BUNDLE)` from [externalize-runtime.mjs](../../../../scripts/externalize-runtime.mjs)
  for the full list. A CDN miss alone does not establish absence in storage.
- Copy only absent objects from each plan `path` into an empty upload directory
  using the basename of its `key`. Recheck size and SHA-256 after copying.
  The plan maps the main Wasm, engine `.so` files served as `.wasm`, and the
  matching source ZIP. Keep the compiled JavaScript on the application origin.
  Upload the individual files inside `runtime/` and confirm each result.
  Never replace or delete a key. On conflict, refresh inventory and verify
  existing bytes. Stop on corruption or unresolved metadata differences.
- Even with zero uploads, verify the entire public plan. Require correct bytes,
  MIME types (`application/wasm`, `application/zip`), year-long immutable caching,
  production CORS and HTTP 206 Wasm range support. Investigate challenges,
  redirects and failed checks without weakening protections. Check for the
  one-year TTL on changed public URLs. Recheck the Linux bundle hashes and
  use the following verifier to generate the receipts. Never edit a digest by hand.

```sh
set -e
node scripts/externalize-runtime.mjs --verify-public "$BUNDLE"
node "$CHECK" check "$BUNDLE"
```

## Bind the receipt to the engine cache

Use a reviewed candidate index. For fingerprints, inspect the `inputs` step
of `prepare-scummvm` and run its reviewed Bash body with `GITHUB_OUTPUT` set
to a fresh scratch file. It hashes NUL-delimited `git ls-files --stage`
records. The index must contain the intended files, modes and blob IDs.
For a previously pushed source commit, use a temporary index to recover
the original values without changing the checkout. Save the reviewed step
body as `$WORK/inputs.sh` and use absolute paths.

```sh
set -e
GIT_INDEX_FILE="$WORK/source.index" git read-tree "$COMMIT"
GIT_INDEX_FILE="$WORK/source.index" GITHUB_OUTPUT="$WORK/source.keys" \
  bash -eo pipefail "$WORK/inputs.sh"
```

1. On the original source index, record `digest` **before** staging the new
   receipt. Confirm the exact `scummvm-runtime-v2-Linux-X64-<digest>` cache
   restored or saved by the successful build against the run log and
   `gh cache list --repo tsilva/scummweb --ref refs/heads/main --key "$KEY"`.
   Never select the newest cache by date or assume it exists.
2. Review and stage `data/runtime-storage.json` and the generated
   `data/runtime-publications/<manifestSha256>.json`. Keep historical manifests.
   Recompute **base** with the new receipt staged using
   `GITHUB_OUTPUT="$WORK/receipt.keys" bash -eo pipefail "$WORK/inputs.sh"`
   on the candidate index. The receipt itself is an input.
3. In the action's published-engine restore step pin the **original** Linux
   cache key and the **new** base. Check the `dist/scummvm.js` SHA-256 against
   `compiledJsSha256` from the Linux plan and update it if changed. Preserve
   all integrity checks. A missing cache uses the normal full build and
   requires another comparison with the verified receipt.
4. In an isolated candidate, reproduce the action's validation, sync and
   `--shell-only` regeneration from the Linux export. Compare managed file
   hashes to the export, run preparation, applicable tests and build, then
   run `node "$CHECK" check public` from that candidate root. Include
   the runtime manager, externalization and retention tests. Review the
   receipt, manifest and action diff. Leave scratch, ZIPs and caches ignored.
5. Recheck upstream, exact candidate inputs and broker pins. If main advanced,
   reconcile first and invalidate stale evidence. Push the scoped receipt
   commit through the [release skill](../SKILL.md#publish-and-verify). Verify
   that CI used the intended engine and matched the receipt. Investigate a
   fresh export before proceeding. Never loop on pushes or reruns.

## Verify the promoted release

Require exact-commit CI, successful delivery, release identity, READY aliases,
purge and cache replacement evidence. Run `node "$CHECK" live "$BUNDLE"`.
It compares the entire production `/runtime-storage.json` with the immutable
manifest and rechecks every public runtime object and range support without
rewriting receipts. Verify the affected player and source offer. For progress
changes, compare the live index and immutable tracker bytes to the prepared
files and exercise the changed engine in Brave. Report both SHAs and workflow
outcomes, uploaded and reused counts, public checks and any remaining gaps.
Keep recovery evidence until verified, then clean up task-owned copies.

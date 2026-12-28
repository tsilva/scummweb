# Verify automatic runtime publication

Read the [storage contract and Worker setup](../../../../docs/production-delivery.md#runtime-storage).
Keep the [verified development snapshot](../SKILL.md#preserve-verified-runtimes)
separate from the production Linux build.

## Before the first rollout

Check whether the dedicated Worker is provisioned for the reviewed workflow
and bucket. CI packages the two modules and deployment configuration in
`runtime-publisher-<sha>-<attempt>` for three days. If setup is pending,
report it before the source push and use the [setup procedure](../../../../docs/production-delivery.md#runtime-publisher-setup)
for that same commit. Provisioning needs its own authorized route. Never grant bucket
credentials to CI or use an artwork, game or site publisher for runtime files.
Check the Worker rejects unauthorized requests. Verify the approved broker
pins before changing delivery workflows. Preserve exact-commit CI, upload,
CDN, staging, promotion, purge and cache replacement gates.

## Follow one push

1. Use the [release procedure](../SKILL.md#publish-and-verify). Identify the
   successful main push CI run for the release SHA and its exact attempt
   in `tsilva/scummweb` (1194484994). In recovery, reuse the existing run.
2. Check **Build and test generated assets** for the manifest digest and the
   `runtime-proof-<sha>-<attempt>` artifact. An existing exact publication
   normally skips both the large export and the privileged runtime job.
   A cache hit alone does not establish publication.
3. For a new digest, require the matching `scummvm-runtime-<sha>-<attempt>`
   export and successful **Publish immutable ScummVM runtime** job. Check its
   summary for SHA, run, attempt, digest, verified count and uploaded plus
   reused totals. Never infer the upload set from a local build. Old releases
   and interrupted attempts can already own some keys.
4. Verify automatic delivery used that CI attempt and accepted the same
   runtime. Require the exact public release result before reporting live.

## Verify the promoted release

Use the repository root at the released commit. Select the CI run, full
`COMMIT` and `ATTEMPT` from the exact delivery evidence. Use an empty, ignored
evidence directory for `WORK`. Confirm the downloaded proof's run and attempt
against GitHub. Proof retention is 30 days.

```sh
set -e
CHECK=.agents/skills/scummweb_build-release/scripts/runtime-check.mjs
gh run view "$RUN_ID" --repo tsilva/scummweb --json workflowName,headBranch,headSha,event,attempt,conclusion
gh run download "$RUN_ID" --repo tsilva/scummweb \
  --name "runtime-proof-$COMMIT-$ATTEMPT" --dir "$WORK/proof"
node "$CHECK" live-proof "$WORK/proof/runtime-proof.json"
```

The check compares the durable publication and production `/runtime-storage.json`,
rehashes public objects and tests byte ranges. For an independently validated
Linux export, `node "$CHECK" live "$BUNDLE"` also works. Inspect the source
offer and exercise the affected game in Brave. For progress changes compare
the live index and immutable tracker bytes to the prepared release. Report
the SHA, CI and delivery links, publication outcome, public checks and gaps.

## Recover a failed attempt

- Inspect the first failing CI or delivery step. A cache probe, handoff or
  purge failure may be secondary to **publish / stage / build**. Determine
  whether promotion occurred before retrying anything.
- On a publisher failure, inspect artifact identity, OIDC claims, Worker
  binding, object metadata and public GET/range responses as applicable.
  Never print credentials or replace conflicting objects. Treat a challenge
  or wrong checksum as a failed check. Fix the cause within authorized scope.
- For an authorized retry of unchanged source, rerun the **entire** main CI
  run so the artifact names, proof and OIDC attempt agree. Retrying only a
  failed job can reuse a previous attempt's artifact. Do not push another
  commit for a receipt, rerun a stale delivery or dispatch around failed CI.
- For a packaging mismatch compare the exact proof, staged source archive,
  loader checksum and immutable receipt. The full changed bundle is retained
  for three days. Verify the original artifact ZIP against GitHub's SHA-256
  before extraction and run the managed bundle and source checks. Missing
  or expired evidence never establishes a match.
- Preserve recovery material while needed. After verified delivery clean up
  task-owned copies. Keep historical manifests and prior runtime objects.

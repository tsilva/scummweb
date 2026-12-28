---
name: scummweb_build-release
description: Build, deploy or verify ScummWEB through CI-gated Vercel Production delivery. Publish changed ScummVM runtimes to R2 and recover from a runtime receipt mismatch.
---

# scummweb: Build Release

Use the current checkout and branch. Read the shared
[$private-skills_release-workflow](/Users/tsilva/.agents/skills/private-skills_release-workflow/SKILL.md)
and [production delivery guide](../../../docs/production-delivery.md).
The checked-in workflows are authoritative for delivery gates and credentials.

## Prepare

Production publication requires an explicit deployment request and branch
`main`. A dirty candidate and existing local commits are permitted when they
belong to the requested deployment or the user explicitly includes them.
Review the complete candidate, preserve unrelated work and stop on unresolved
conflicts or remote divergence. Do not switch branches or discard work.

### Prepare generated assets

For fresh or isolated candidates, reuse available verified `.cache/artwork/`
files and generated JPEGs in `public/social-cards/` from an existing ScummWEB
checkout or candidate. Copy missing files into task-owned candidate directories;
preserve source caches and the candidate's selected artwork, catalog and
social-card manifests. Keep artwork size/SHA-256 and card input/image-hash
validation enabled. Missing, stale or corrupt entries use normal regeneration.

Before testing, run `pnpm run prepare` in the candidate to stage the runtime and
refresh generated game-progress and social-card metadata. Repeat after
incorporating upstream changes affecting catalog, copy or artwork. Use the
documented runtime/shell regeneration path first when needed. Review generated
manifest changes against the intended release and keep cache files out of Git.

Run applicable syntax and regression checks and a production application build.
Run tests and builds sequentially; both can generate artwork and share its lock.
Reuse completed checks for unchanged source. Use a separate project-relative
`SCUMMWEB_DIST_DIR` for the build when a development server is running, as
described in the [maintenance guide](../../../docs/maintaining-scummweb.md#development-commands).
Native changes also require the upgrade skill's patch ledger, offline checker,
rebuilt tracked runtime and matching corresponding-source archive.

### Preserve verified runtimes

After runtime validation and affected Brave QA, immediately preserve the complete
`scummvm-shell/` bundle in a unique, ignored
`.local/evidence/<task>/verified-runtime/` snapshot. Include plugins, data,
catalog/config, shell, runtime manifests, licenses and corresponding-source files.
Copy independent bytes; avoid links to mutable shared assets or build caches.

Keep a receipt beside the bundle with the base commit, ScummVM/toolchain pins,
the complete source-input path/SHA-256 manifest from
`scripts/write_source_info.py`'s `build_sources()`, its `--fingerprint` result,
every bundle file's relative path/SHA-256, and the checks and QA evidence covering
those bytes. Verify source inputs against the corresponding-source ZIP and run
`node scripts/manage_scummvm_assets.mjs validate SNAPSHOT_BUNDLE`.
Compare input and bundle manifests before and after copying; reject a changing
or incomplete capture and require copied hashes to match both passes. Copy to a
temporary sibling and rename the snapshot into place only after verification.

Before reuse, compare the recorded source-input paths/hashes and pins with the
actual scoped release candidate, then verify all snapshot file hashes, source
archive and runtime metadata. Confirm its catalog, config and other bundle
assets also match the intended candidate; preserve newer intended changes through
the documented regeneration and verification path. Run the offline patch checker
against that candidate and the bundle validator against the snapshot. Reuse matching verified
bytes without recompiling merely because another task replaced shared outputs.
Missing provenance, mismatched inputs or failed checks require the normal
rebuild/verification path; never relabel stale binaries as a newer build.

Use the snapshot for an isolated candidate or scoped Git staging; preserve
concurrent working-tree assets. Bind candidate checks to the saved bytes and
retain the normal application-build, CI and Production verification gates.
Keep the snapshot through exact-commit deployment and live verification, and
longer while needed for an active handoff or recovery. Remove completed,
task-owned snapshots through the normal artifact-cleanup policy.

## Check runtime publication before pushing

Run this read-only check from the repository root against the prepared candidate.
Use the snapshot path instead when releasing from a preserved bundle. For
recovery of an already pushed SHA, start with its existing CI run.

```sh
node .agents/skills/scummweb_build-release/scripts/runtime-check.mjs plan scummvm-shell
```

The local result is a forecast. A local build can differ from Linux CI even
with identical inputs. Never publish local binaries or infer the upload list
from this forecast. The site asset publisher does not publish `runtime/`.

- If `needsPublication` is false and build inputs are unchanged, follow normal
  delivery. A failed validation requires investigation.
- If it is true, build inputs changed or delivery is blocked, read
  [Runtime publication](references/runtime-publication.md) before pushing.
  Explain that a changed Linux runtime normally needs a source push and a
  second push with the verified receipt. A push-only request does not authorize
  R2 writes. For an authorized release, carry both stages through verification.

## Publish and verify

Use [$private-skills_push](/Users/tsilva/.agents/skills/private-skills_push/SKILL.md)
to commit the approved candidate and push `HEAD:refs/heads/main` to its configured
destination. Reconcile the published README description after the push.
Ordinary website deployments have no version tag or GitHub Release and publish
no release notes. Any requested outbound message retains draft approval.

Each main push triggers `CI` and successful exact-commit CI triggers
`Production delivery`. Monitor both for each pushed full SHA. If CI exports
`scummvm-runtime-<sha>-<attempt>` or packaging reports `Runtime differs from
the verified R2 publication`, follow [Runtime publication](references/runtime-publication.md).
The first delivery can stop before staging. Keep that gate intact and resolve
the mismatch within the authorized release. For other failures, stop at the
failed gate, inspect its logs and preserve evidence. Never bypass delivery
with a direct Vercel deployment. Manual dispatch after an authorized repair
requires successful exact-commit CI.

Confirm the intended Vercel project/team, deployment SHA, Production READY state
and `scummweb.tsilva.eu` alias. For a runtime publication complete the
[live runtime checks](references/runtime-publication.md#verify-the-promoted-release).
Replay the affected public flow in Brave and close task tabs. Report commits,
workflow links, publication outcome and verified live URL. Distinguish pushed,
deployed and browser-verified states.

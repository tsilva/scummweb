# Production delivery

Use the [build and release skill](../.agents/skills/scummweb_build-release/SKILL.md)
for agent-operated builds, deployments and production verification.

[CI](../.github/workflows/ci.yml) runs Dependency Review and two application
jobs in parallel on separate GitHub runners. The shared Node and pnpm workflow
installs the locked workspace dependencies and runs the
[local source checks](../.github/actions/node-pnpm-checks/action.yml), including
the dependency audit, lint, source tests and tool suites. The build job uses the
shared setup action and tests the generated runtime and social cards.
Pull requests and merge groups run `pnpm build`. Main pushes run
`pnpm run prepare` instead. Production staging performs the only Next.js
compilation for that release, using the synchronized public settings, release
ID, CDN paths and source maps. A main CI pass alone does not certify the
Production build. A failed build blocks submission and promotion.

[The CI test script](../scripts/ci-tests.sh) partitions the same files as
`pnpm test`. New files default to the source job. Assign tests that depend on
generated files to the built group. To reproduce the two groups locally,
run `bash scripts/ci-tests.sh source`, then `pnpm build` and
`bash scripts/ci-tests.sh built` in sequence. Both jobs must pass.
The source, backbone and browser-tool suites run concurrently and every
exit status must pass. On main pushes seven longer source suites run in
the generated-assets job to balance the two runners. To reproduce that split set `GITHUB_EVENT_NAME=push`
and `GITHUB_REF=refs/heads/main` for both test commands.

Pull requests and merge groups run both named checks, `Dependency security
and application gates` and `Dependency review`. On a main push, the application
gate skips its own runner only when the source checks, generated assets and
full snapshot secret scan all succeeded. Any failure, cancellation or
unexpected skip still triggers the gate to reject the run. Dependency review
remains mandatory. [Production delivery](../.github/workflows/production-delivery.yml)
requires successful CI for the exact main commit.
The [shared workflow](https://github.com/tsilva/.github/blob/6b6b4fb4544daeea17d180e5155eb70f8e0a5dd9/.github/workflows/broker-r2.yml)
owns checkout, the previous index, the sync barrier, public build configuration
step, Next extraction, submission and artifact transfers. Pin the workflow,
change classifier and Vercel verifier together. The
[preparation hook](../.github/actions/prepare-prebuilt/action.yml) owns
ScummVM, tool installation and caches. The
[build hook](../.github/actions/build-prebuilt/action.yml) owns application
checks, static pages, source map sealing and the base asset plan. The
shared extractor appends Next files to that plan before hashing it. Keep
the early observer's job name in sync with `publish / stage / build`.
The local publication wrapper preserves the Worker's OIDC identity.
If GitHub's artifact count temporarily differs from the list during an
upload, the observer retries up to three times at 1.5-second intervals.
It accepts only a complete list with the exact release receipts.

Delivery verifies the exact CI run in parallel with change classification
and the snapshot lookup. The comparison for each candidate starts alongside
its job lookup. Only a confirmed promotion can supply the comparison result.
It reuses the successful snapshot scan only when the job name, commit, run
and attempt match. Manual delivery and missing evidence trigger a fresh
scan before any Production sync. Automatic deliveries compare both sides
of renames against the last confirmed promotion. Documentation and direct
test suites (`test/*.test.mjs`, `scripts/test/*.test.mjs`, and
`agent-backbone/test/*.test.js`) still run CI. If those are the only
changes, the workflow records a skip and omits sync, staging, publication
and Lighthouse measurements. The live commit remains the last promotion.
The next run looks through explicit skips in the five most recent successful
runs for its comparison and R2 cache key. Unknown history, incomplete
comparisons and manual delivery use the full release path. The shared sync workflow rechecks completed CI for the exact
commit before syncing the Production allowlist from Infisical.

Application and staging checkouts omit generated `scummvm-shell/data/` and
`scummvm-shell/scummvm.js`. Runtime inputs remain in the checkout. The build
and staging jobs restore and validate the generated bundle or rebuild it
before use. The security scan always checks the full snapshot. These jobs
prefer a compatible hosted Node installation with pinned setup as a fallback.

Staging starts the frozen pnpm install before restoring the CLI cache.
It verifies the [installed Vercel CLI](https://github.com/tsilva/.github/blob/07d82597e9356dc62fcf76355a9f7afe85c689c7/.github/actions/r2-prebuilt/install-cli.sh) and
the pinned Sentry CLI concurrently. It requires both tools when promoting
and restores and validates the runtime while pnpm is installing. This path
uses Node built-ins and reuses the tracked catalog even on a cache miss.
The install must succeed before application scripts prepare public assets. With the full immutable
catalog, staging runs `pnpm run prepare:base` to prepare runtime files,
artwork and game progress while restoring the social cards. The shared
workflow then restores the previous manifest. Staging requires preparation to finish before reading Production
settings and generating cards. Local `pnpm run prepare` runs both phases
in sequence. Only background task exit statuses cross steps. A missing result blocks the build.
Staging also saves the public manifest in a commit-specific cache for later
handoffs. A cache miss or save failure never substitutes for verification. The CLI cache
key covers the OS, architecture, Node major, shared npm lockfile, installer and digest algorithm.
Before adding the CLI to the path, the job compares every restored file,
executable bit and symbolic link against the reviewed Linux x64 tree digest.
A miss or mismatch uses a separate fresh installation with lifecycle scripts
disabled and a one-day release cooldown. Only matching trees can seed the
cache. A fresh install must also match before use. Review CLI updates and
the Linux tree digest in the shared repository before updating the pin.

The Production broker reconciles the Infisical runtime allowlist before
staging. A source diff cannot detect changes to write-only Vercel secrets.
Staging without promotion leaves Production bindings unchanged. The settings
job verifies the project and passes only public settings to the build,
including the Sentry DSN and Dropbox app key. For the full immutable catalog,
staging prepares assets once and sets the local build command to `next build`.

The build runs `vercel build --prod --standalone` in GitHub Actions. Keep
`--standalone` so server functions include their dependencies. The build
rejects function configurations with file references back to the build
workspace. Only `.vercel/output` goes into the prebuilt archive.

The [deployment broker](https://github.com/tsilva/.github/blob/6b6b4fb4544daeea17d180e5155eb70f8e0a5dd9/.github/actions/production-delivery/fleet_delivery.py)
checks the artifact ID, repository, commit, run, attempt and digest. It
extracts the archive on a separate runner and stages the verified package
with `--skip-domain` and `--no-wait`. The build has no access to the
deployment token or the Infisical reader. The broker checks the returned
deployment identity and waits for Vercel to report readiness.

After runtime sync, a [read-only job](https://github.com/tsilva/.github/tree/07d82597e9356dc62fcf76355a9f7afe85c689c7/.github/actions/r2-prebuilt/observe)
looks for the encrypted maps and, when enabled, the public artifact. It
requires unique, unexpired artifacts for the same repository, main commit,
run and attempt. The two isolated publishers can start while Vercel
submission finishes. The observer uses an extra runner while waiting.
It has no OIDC access and never downloads or executes the artifacts.

Staging requires all artifact IDs and a successful submission. Do not retry
submission inside the job. Verification checks the commit, run, attempt, manifests, empty
alias list and function inventory. Before promotion the job compares both
artifact IDs, the manifest digest and the incremental flag against the
final staging outputs. It requires successful sync, staging, verification
and all applicable publishers. The promotion action rechecks the head of
`main`, then verifies the alias immediately after promotion and retries
after one and two seconds before backing off. It logs poll count and timing.

A failed run can leave an unaliased deployment, Sentry maps or unused
immutable objects. Rerun the whole delivery for a new attempt. Staging
without promotion requires Vercel verification and skips both publishers
and the observer.
Vercel's automatic Git deployments are disabled.

After `vercel build`, the staging job packages the homepage, compatibility
page, game landings, and catalog game launch pages as static CDN files. It
matches their HTML and navigation payloads against the Next.js build and
preserves the separate Next.js navigation routes. The legacy bucket player
continues to use ISR.

The packager groups game slugs only when they have the same literal path
suffixes for the same headers or alias destination. Each pattern is anchored
and bounded to 2,500 characters. The full-segment rewrite captures the entire
page name, including any `/play` suffix. Keep the filesystem boundary and
Next.js header checks in place. Run
`node --test test/materialize-static-landings.test.mjs` after routing changes.

The standalone [secret-scanning workflow](../.github/workflows/secret-scanning.yml)
calls the shared scanner on `tsilva/.github` `main` for every branch push. It
scans commits reachable from the pushed tip and absent from the previous tip.
If a history rewrite leaves the previous tip unavailable at checkout, it scans
all history reachable from the new tip. This change-range scan runs independently of the
full checkout scan required for Production.

The CI build and the separate Vercel staging job each prepare a complete
ScummVM bundle. Both jobs use a shared cache key derived from the
runner platform and tracked runtime build inputs. Browser-tool installs and
test-only edits leave that key unchanged.

When the full bundle misses, GitHub Actions can restore the pinned Emscripten
SDK and codecs, compiler objects from ccache, and the previous Make outputs.
The Make cache requires matching toolchain and configuration inputs and
accepts changes to existing C++ implementation files. Make rebuilds affected
targets. A plugin-only change can reuse the linked core, while a shared engine
change can relink it. Changes to headers, source paths, or build configuration
fall back to a fresh Make build, with ccache still available for unchanged
compilations. The first main push with a new toolchain cache key seeds the caches.

Both jobs generate the matching corresponding-source archive on a rebuild and
verify its checksum and the runtime checksums. Vercel staging checks them again
in the finished deployment artifact. CI logs show the Make cache decision,
which targets compiled or linked, and the compiler cache statistics.

The CI build restores rendered social cards from the CI cache, falling back
to the Production cache. The build's preparation step verifies input and JPEG
hashes and regenerates missing, changed or damaged cards. The integration test
checks the files produced by this build against the manifest and rewrites
without regenerating them. Standalone tests still generate their own cards.
Only successful build jobs on main pushes save a new CI card cache.
Production caches cards by the card and artwork manifests, rendering scripts
and dependency lockfile. An unchanged cache key avoids saving another copy on
each commit. Restored files still pass the same input and image hash checks.

Automatic delivery accepts only successful main-push CI from this repository,
for the same SHA as the delivery run and the current head of `main`. The CI
workflow path, immutable repository IDs, run ID and rerun attempt are checked
again against GitHub before secret access. Failed, cancelled, forked, stale or
superseded runs cannot deploy. Manual and secret-change relay dispatches remain
available, but fail immediately if the latest exact-commit CI is not already
successful. CI artifacts and caches are not imported into the trusted sync job.

The [pinned trust contract](https://github.com/tsilva/.github/blob/5c2df7794a257d5fba85d3c5b99ae649134efee5/.github/actions/production-delivery/README.md)
defines the OIDC policy, caller-to-vault mapping, and allowlist. The trusted
sync job keeps application secrets inside its boundary. Vercel supplies
runtime secrets at deployment. Keep **Require Separate Values** enabled and
classify public settings in the pinned `configNames` list. Disable redundant
native Infisical syncs once delivery has successfully replaced them.

Configure the public Dropbox OAuth client ID as Vercel project Config for the
prebuilt job. The workflow accepts the original plain binding during conversion.
Preserve the client ID and its registered callback URLs. The build uses only
the public client ID.

After diagnostics consent, the browser sends events directly to Sentry.
Keep `tunnelRoute` explicitly disabled. The prebuilt stage rejects a generated
`/sentry-tunnel` function or rewrite. Browser privacy tools can block direct
delivery, so check the browser transport separately from server reporting.

The build reads the public browser DSN from Vercel and generates browser
and server source maps with Debug IDs. A credential-free compile hook adds IDs
to server entrypoints when the compiler omits them. The shared Sentry handoff seals the matching assets and removes the maps from the deployment
before staging. The trusted uploader obtains the upload credential through
Infisical OIDC and waits for Sentry to process the exact commit's maps.
Promotion requires that upload and the existing staged runtime checks to
pass. The pinned broker reads `VERCEL_TOKEN` through GitHub OIDC from
`scummweb-vercel-broker` in Infisical (`prod`, root). Application builds
receive public settings only. To stage without promotion, use the
`stage_prebuilt` input on Production delivery. The nested prebuilt workflow
accepts only the registered Production caller.

The Infisical webhook relay can dispatch the same workflow on `main`.
Its signed webhook is scoped to `prod`, `/`, and `secrets.modified`.
Confirm activation and per-app delivery before relying on it. A relay or
dispatch acknowledgement confirms acceptance. Check the exact commit's
workflow and Vercel Production status for deployment success.

After fixing a failed gate, use **Actions → Production delivery → Run
workflow → main**. To stage a Production-configured artifact without
assigning production domains, use **Stage prebuilt deployment** from
`main`. Its run summary links to the staged deployment.

The reusable delivery workflow records `prebuiltCommit`, `prebuiltRun`, and
`prebuiltRunAttempt` on the Vercel deployment. It reads them back before
promotion. RepoMan uses those fields to find the GitHub Actions attempt and
match the deployment to the build and upload steps in its staging job.

## Worker releases

Use [scummweb-runtime-publisher](../.github/workflows/release-runtime.yml), [scummweb-site-asset-publisher](../.github/workflows/release-site-assets.yml), [scummweb-privacy-prompt](../.github/workflows/release-privacy.yml), [scummweb-legacy-assets](../.github/workflows/release-redirects.yml).

The owner dispatches the pinned application workflow on main after successful push CI. Leave promotion off to build without deployment credentials, verify the artifact and check the active version, bindings and public behavior. Review the source commit, package and module digests, previous version and run attempt. For a separately approved release at the same commit, enable promotion and supply the verified package SHA-256 without its prefix. Keep the prior version for rollback and verify the service after promotion.

The trusted publisher reads only the registered script's Individual Workers Editor key from the dedicated Worker deployment project. The caller cannot select a credential or destination. Manage routes and migrations separately.

## Worker build evidence

Dispatch [Build Worker candidates](../.github/workflows/worker-build.yml) as the owner after push CI passes on the current main commit. The job has read-only GitHub permissions and no deployment credentials. It records the repository, commit, CI run and attempt, build run and attempt, per-file hashes, artifact ID and archive digest. Choose `publishers-and-privacy` for the site publisher, runtime publisher and privacy prompt. The runtime package includes its imported authorization module.

Choose `legacy-redirects` separately for the redirect Worker. The verifier identifies itself as `ScummWEB-Release-Verification/1.0` on the registered games origin, rejects redirects and checks each public asset’s CORS headers, cache policy, type, length and SHA-256 before packaging. A challenged response blocks the legacy package. Use only a successful run for the selected target and exact commit. Keep storage bindings and routes isolated across the four Workers.

This workflow stops after packaging. For a separately authorized release, the trusted publisher must independently verify provenance, artifact bytes, active version, compatible rollback and bindings before changing traffic. Record the deployed version and live checks. A successful build alone leaves the Worker unchanged.

## Immutable public assets

The GitHub Actions repository variable `SCUMMWEB_IMMUTABLE_CATALOG` controls the
rollout. Use `1` for the shared catalog and gallery snapshots. After verifying
that rollout, use `all` to include site images, install assets, social cards,
player code and data, and Production Next.js scripts, stylesheets and WOFF2
fonts. An unset or empty variable uses the legacy URLs.

Production sets Next's asset prefix to
`https://games.scummweb.tsilva.eu/site-assets/next`. After sealing source
maps, packaging accepts only generated chunks, build manifests and font
files. It checks homepage references and removes staged copies. Scripts
and stylesheets keep the native filenames and deployment query for lazy
imports and version skew protection. CSS uses each font's SHA-256 as its
`v` token across releases. Native paths require a separate SHA-256 check.
Any existing key with different bytes stops the release. Preserve every
key referenced by a retained manifest, including shared Next paths. The
publisher is never on the visitor request path.

With the full rollout, Readme / License links use the immutable text files
already published with the runtime. Preparation hashes the local notices
before rendering. Staging must match each pinned URL, digest, content type
and cache policy against the runtime publication. Keep the same-origin
`/launcher/notices/` files for old links and builds without the hash map.
After preparation run `node --test test/runtime-notice-links.test.mjs`.
Verify that a game page links to the hashed notice and that a second request
to that URL returns a Cloudflare HIT with the same bytes as the local file.

With the full rollout, the player document stays on the app origin for
legacy handoffs, frame messaging and browser storage. Packaging extracts
the asset map, launch code, controls and exit code into four versioned
classic scripts under `/player/` in the same R2 release manifest. Their
preloads and parser-blocking tags use matching SHA-256 integrity and
anonymous CORS settings. A missing, duplicated or reordered hook blocks
packaging. Keep the player document out of shared caches. Its launch and
save parameters can vary between visits.

Legacy player script and data URLs redirect without caching to their
verified immutable objects. Standalone staging keeps Next assets local.
Set `SCUMMWEB_DISABLE_R2_NEXT=1` before a new Production build to use
Vercel for Next files again. Roll back to a known deployment for immediate
recovery and retain both sets of assets.

The prebuilt job generates the bytes and SHA-256 manifest in the
`scummweb-public-assets-<commit>-<attempt>-<manifest-sha256>-<incremental>`
Actions artifact. The last field is `true` or `false`. The independent
verifier checks the digest against the downloaded manifest and also accepts
the previous name ending at the attempt for older runs. The dedicated
`public-asset-publish.yml` job receives that exact artifact, checks the local
bytes, and calls the `scummweb-site-asset-publisher` Cloudflare Worker.
The Worker source is in `cloudflare/site-asset-publisher.mjs`. Its
`SITE_ASSETS` binding targets the `scummvm-games` bucket. GitHub Actions grants
the job a short-lived OIDC identity for this Worker. The Worker verifies the
signature, audience, repository, branch, environment, and both workflow
identities. Authenticated POST requests to `/verify` check up to 32 exact
`site-assets/` keys per batch. Only missing positions are returned. The
Worker rejects conflicting size, SHA-256, MIME type or immutable cache
metadata. It permits conditional creates under that same prefix and checks
the stored metadata after writing. Deploy this compatible Worker before
enabling the batch client. Keep these objects available for old pages and
rollback targets. Artwork and game publishers retain their separate scopes.

[Staging](https://github.com/tsilva/.github/blob/07d82597e9356dc62fcf76355a9f7afe85c689c7/.github/actions/r2-prebuilt/asset-handoff.mjs) checks the bytes of every
file before the handoff. On the first attempt of an automatic release it
can restore the cached manifest from the previous successful main delivery.
It sends the complete new manifest plus files with a new key, digest, length,
MIME type or cache policy. Deployment query changes alone do not change bytes.
The index is a hint and never authorizes reuse. Missing or unusable indexes,
manual deployments and reruns send a complete artifact.

The isolated publisher validates all supplied files and checks every R2 key
through the authenticated Worker. If an omitted object is absent or its
metadata disagrees, publication stops before any write. For missing objects,
rerun the entire workflow to send the full set. Conflicting immutable content
requires a new key. The publisher sends only missing objects. Temporary network
failures, rate limits and selected server failures get at most two retries. A rerun reuses completed uploads.
The staging job sets `scummwebPublicManifest` in Vercel metadata and the
verification job checks it before promotion.
The digest identifies the public dependency list at
`site-assets/<digest>/publication.json`. Its presence alone does not establish
delivery success. Protect staged deployments and unfinished publications
during any independent cleanup. No deployment job prunes objects.

Routine automatic releases use incremental public verification. Every release checks
local bytes and the R2 checksum, size, MIME type and cache metadata for each
key, including readback on creation. A storage error blocks promotion. The
publisher checks the manifest, all writes and changed assets publicly. Uncertain history triggers full public checks.

The Production workflow compares both sides of renames against the last
confirmed promotion. It requires a full public CDN check for changes to
the Worker, URL generation, asset packaging, runtime inputs, Next or Vercel
configuration, or dependencies listed in its delivery filter. An incomplete
comparison or manual Production dispatch also selects full verification.
Set the repository variable `SCUMMWEB_FULL_CDN_CHECK=1` before releasing
external DNS, CORS or caching changes, or delivery changes outside that filter.
Keep the filter current when moving generation or serving code. Full mode
checks every manifest URL for status, size, SHA-256, MIME type, cache policy
and CORS, plus byte ranges for player data. Standalone staging keeps its
public checks without a publisher identity.

After the Vercel alias is verified, [the pinned purge job](../.github/workflows/refresh-pages.yml)
requests a Cloudflare purge for exactly `https://scummweb.tsilva.eu/` and
`https://scummweb.tsilva.eu/compatibility`. The additional `invalidate` job verifies promotion
and purges the entire `scummweb.tsilva.eu` hostname. This covers game
landings, public player shells, and static pages such as the privacy notice.
The region-specific consent API, callbacks, in-app browser rewrites,
credentials and navigation payloads bypass the HTML cache. Use a 24-hour
Cloudflare-only lifetime and revalidate in browsers. The response rule
sets s-maxage to 86400 for eligible 200 HTML responses without Set-Cookie.
Browsers revalidate. Keep PURGE in the cache eligibility method filter.
Confirm a warm entry changes before expiry and both pages return HIT with
the promoted version. Apply the same invalidation on rollback.
Immutable assets remain
available to older pages. The purge runs after each promotion, including
manual Production delivery. Skipped deliveries and staging do not purge.

The trusted reader has no checkout, inputs or build artifacts. Keep the
Production `CLOUDFLARE_CACHE_PURGE_TOKEN` at the root of the isolated
`scummweb-cache-production` project. The token grants Cache Purge for the
`tsilva.eu` zone. The original purge job limits use to those two URLs. The additional job
uses the same revision as the cache contract and only the site hostname. Review
and provision any replacement workflow pin in Infisical before changing
its full SHA reference. Never expose the token to builds, Vercel or probes.

A separate read-only [browser check](https://github.com/tsilva/.github/tree/07d82597e9356dc62fcf76355a9f7afe85c689c7/.github/actions/release-audit/verify)
starts after the page purge succeeds. It restores pnpm downloads, installs from
the frozen lockfile and starts the browser. The status reader checks
the current run, attempt and commit for successful promotion and purge
jobs before either page loads. Partial retries preserve the original
promotion version. Keep the job names in sync with the shared action.

The locked desktop collectors check both canonical URLs concurrently
in separate browser contexts without query strings, scoring or stored
traces. Each verifies the HTML deployment ID and checks Next scripts
and stylesheets for the configured origin, deployment version,
successful response and content type. Keep
the page list aligned with the purge job and Cloudflare cache rules.
A failed purge, stale page or persistent challenge fails delivery after
traffic has moved. Check the alias and both pages before retrying failed
jobs for that release. If broken, restore the previous deployment, purge
the site hostname again and verify the restored version.

The [publication job](../.github/workflows/public-asset-publish.yml) pins
the [shared R2 action](https://github.com/tsilva/.github/tree/07d82597e9356dc62fcf76355a9f7afe85c689c7/.github/actions/publish-r2-assets)
to a reviewed commit. ScummWEB still prepares the public files, selects the
verification mode and requests hosted CDN verification. The shared action
downloads the same run's artifact directly, validates it and publishes it
without a checkout. Keep this job in the local reusable workflow so the Worker
can verify its existing GitHub OIDC identity. The deployment verification,
asset publication and Sentry upload run in parallel. All must pass before
promotion. Changes to the action pin or publication workflow trigger a full
CDN check. Promotion requires a receipt with the exact staged digest, object
counts and selected verification mode. Full checks require a successful
public check for each object. Routine releases verify every object in storage.
To revert, restore the matching workflow, preparation hook and shared pin together.

The production job summary records the deployment ID, commit, static output
size and publication metrics. Uploaded counts and bytes exclude the manifest
itself. Compare successful Production delivery runs from workflow start to
completion separately from CI and the publisher step.

The broker validates the complete caller and prebuilt workflow digests.
Keep their observer revision registered together with the CI snapshot.
Update the storage and public verification actions together in the separate
publisher workflow. The hosted publisher verifies the manifest, selected asset bytes and ranges
after successful storage. Only an explicit Cloudflare challenge can trigger
an independent hosted read, which must pass the same checks. A local process
cannot authorize promotion.

The catalog points to the exact gallery version. HTML on canonical site URLs
continues to discover the current catalog. Cloudflare's terminal `v=` rule
makes the versioned responses eligible and uses their origin cache lifetime.
Ordinary object keys contain the digest. Next keys use the immutable
framework path. An edge miss can still fetch the old bytes after a release.

The homepage renders its featured game and the first game cards in HTML, then
loads the shared catalog after the hero renders. The compatibility page
renders an initial list and full summary counts. Searching, filtering, or
scrolling near the end of the list requests the versioned compatibility
snapshot. Saved-game settings load the shared catalog when opened.
With the full immutable rollout, the staged artifact replaces current
social-card copies and both legacy social-card aliases with one exact
307 rule per verified R2 image. Local Next rewrites remain available.
The packager also removes single-purpose version headers shadowed by
unconditional runtime redirects. Keep the matching version checks for
files still served at the origin and preserve source-offer links.
Review the rule counts printed during staging and verify the direct JPEG
and both game aliases resolve to the same immutable URL. Earlier
versioned R2 URLs and existing deployments remain
available for rollback.

After each rollout, verify Cloudflare hits and browser cache headers for the
new URLs, then load the prior catalog URL and a game. Purge any affected
canonical discovery URL after a rollback. Use a new object and token to
correct immutable bytes already published to browsers.

## Dependency updates

[Dependabot](../.github/dependabot.yml) groups npm and GitHub Actions patch and
minor version updates into one Monday pull request for manual review. Both
ecosystems use a one-day release cooldown. Open a separate pull request for
major upgrades. Dependabot security updates follow their own policy.

After you merge a Dependabot pull request, the update follows the main-push CI
and Production delivery path.

## Privacy request intake

`/privacy` links directly to the dedicated Gmail inbox. The public contact
address is set in [`app/privacy/page.js`](../app/privacy/page.js). For an address
change, update the page and verify that the deployed link points to the
monitored inbox.

Track the date each rights request arrives. Respond within one month. If a lawful
extension is needed, explain the reason within that month and record the revised
deadline. Verify the requester only to the extent needed to handle the request.
Use the report ID, or the game and approximate submission time, to look for an
in-game bug report in Sentry.

## Production performance audits

[Lighthouse CI](../.github/workflows/lighthouse-ci.yml) runs daily at 04:17 UTC.
The [shared workflow](https://github.com/tsilva/.github/blob/07d82597e9356dc62fcf76355a9f7afe85c689c7/.github/workflows/daily-lighthouse.yml)
checks the last promotion, including its attempt, and skips an unchanged
deployment with a successful audit receipt. Dispatch on main to force a
measurement. A failed audit leaves the release eligible for another try.
The comparison receipt lasts up to 90 days. Missing history triggers a
new measurement. Category score drops produce warnings in the audit run.
The daily audit is independent of the two-page release check.
It uses the exact Lighthouse version pinned in the package lock, the standard
simulated desktop settings, and three runs. Existing analytics request exclusions
remain; application and Cloudflare bot-protection scripts are included.

The run summary lists every score and identifies Lighthouse's representative run
using its median FCP/TTI selection. The `lighthouse` artifact retains every HTML
and JSON report plus traces and network logs for seven days. Cookie and authorization
values are removed in memory before artifacts are written. Automatic audits
preserve stale opening reports separately. If Cloudflare serves one older
release consistently, the browser closes and the collector waits for the
bounded retry interval (up to 605 seconds, independent of the 24-hour TTL).
With no usable Age it tries one immediate navigation before allowing a single
bounded wait. A stale release requires investigating the purge.
All three scored samples must match the selected Production deployment.
Mixed, unavailable or newer assets and stale pages after the wait fail
verification. Run `node --test test/lighthouse-ci.test.mjs` for collector
validation without launching a browser.

## Runtime storage

Keep the complete runtime in development and through GitHub Actions validation.
After rendering static landings, the prebuilt job measures the static files
and routing configuration before and after packaging. These logical byte
counts exclude functions and provider-specific storage accounting.

A trusted main push publishes the tested Linux runtime in the same CI run.
[CI](../.github/workflows/ci.yml) validates the source offer, compiled JavaScript,
Wasm, plugins and matching source ZIP. Its small `runtime-proof-<sha>-<attempt>`
artifact records the full ordered manifest, loader checksum, commit, run and
attempt for 30 days. Runtime cache keys derive from the indexed build inputs
including the shell, which also ships in the source archive. A cache miss uses
the normal native build with compiler caches. Receipts never change cache keys.

The lookup first checks historical manifests in Git, then
`https://games.scummweb.tsilva.eu/runtime/manifests/<manifestSha256>.json`.
A valid exact match skips the runtime upload. Only an explicit missing object
starts publication. Other errors and conflicting receipts fail the build.
CI exports a changed managed bundle as `scummvm-runtime-<sha>-<attempt>` for
three days. The [runtime publisher](../.github/workflows/runtime-publish.yml)
runs only after the application, generated assets, snapshot scan and dependency
checks succeed. It downloads that artifact by ID without checking out or
executing application code. Pull requests and merge groups have no publisher.

The publisher checks existing keys against authenticated storage metadata
and hashes their public responses before writing. It conditionally creates
only absent `runtime/<sha256>-<filename>` objects. Plugin names end in `.wasm`
on R2. The public check requires correct bytes, size, type, cross-origin access,
one-year immutable caching and a valid range on the largest engine. Only then
can the publisher store and reread the immutable manifest. A failed publication
blocks CI. Partial uploads can be reused by a subsequent verified attempt.

Automatic delivery restores the triggering CI proof with read-only Actions
access. It matches the staged bundle and loader to the exact SHA, run and
attempt. Both automatic and owner-dispatched packaging require successful
exact-commit CI and an independently matching publication before removing the
runtime bytes from the prebuilt output. The [packaging step](../scripts/externalize-runtime.mjs)
requires the same ordered paths, keys, sizes and checksums. No mutable latest
receipt or second Git push is involved.

The prebuilt job embeds the verified R2 URLs in the player and cloud
save frames. The player preloads the pinned WebAssembly module and uses the
same map for engine downloads, including range reads. Each open frame keeps
its own URLs across deployments. The source offer links directly to the
archive for that build. The original URLs still redirect for older clients
and bookmarks.
The JavaScript, plugin index, source page, checksums and license notices stay
on the application origin. The delivery job needs no bucket credentials.

### Runtime publisher setup

Provision the dedicated
[Worker](../cloudflare/runtime-publisher.mjs) using the reviewed
[Worker configuration](../cloudflare/wrangler.runtime.toml). After all build,
test and scan checks pass, verify the original Actions artifact digest and
compare all three files in `runtime-publisher-<sha>-<attempt>` with the reviewed
main commit. Deploy those ES modules without rebundling through the approved
Cloudflare administration route. CI has no Worker administration permission.
This setup is required once and again for reviewed Worker changes. If the
first publisher job already stopped, rerun the entire CI workflow on that
commit after setup.
The `RUNTIME` R2 binding points to `scummvm-games`. The Worker hostname must be
`scummweb-runtime-publisher.eng-tiago-silva.workers.dev`. Keep the site asset
publisher, game ZIP and artwork routes separate. Never give GitHub a bucket key.

The Worker verifies GitHub OIDC for the repository and owner IDs, Production
environment, hosted runner, main push, exact CI caller, reusable publisher,
commit, run and attempt. It accepts authenticated metadata checks for up to
24 exact entries, conditional creates of runtime objects up to 64 MiB each,
and canonical manifests up to 128 KiB. It provides no listing, data download,
overwrite or delete route. Keep public GET and range access on the games
hostname. Do not cache misses or challenges. Require a 401 for a well-formed
unauthenticated check and a 404 outside the runtime paths before enabling use.
A negative probe alone cannot establish that the binding and signed writes work.

Follow the [release skill](../.agents/skills/scummweb_build-release/references/runtime-publication.md)
for rollout, verification and recovery. The optional
`node scripts/externalize-runtime.mjs --verify-public BUNDLE` check is read-only.

### Runtime cleanup reports

Each deployment records its exact object keys in `/runtime-storage.json`.
The release job records the manifest digest in Vercel deployment metadata as
`scummwebRuntimeManifest` and verifies it on the immutable deployment ID.
The scan resolves that digest from the historical `data/runtime-publications/`
files or the public R2 manifest and validates all entries. Preserve both for
retained deployments and rollback, including URLs behind Vercel Authentication.
Missing or inconsistent manifests stop the scan. The initial deployments are recorded by
verified deployment ID and commit in `legacy-deployments.json`.

Use `node scripts/plan-runtime-cleanup.mjs INVENTORY [PREVIOUS_REPORT|-] [GRACE_DAYS]`
to generate a read-only report. Its inputs are a verified inventory and the
previous report. The inventory includes the project ID, an `observedAt` Unix
timestamp in milliseconds, `complete: true`, all retained `deployments`, and
any `pending` runtime publications. Each deployment entry includes its `id`,
`manifestSha256` from Vercel metadata, and the parsed `manifest`. Pending
entries carry the same digest and manifest. A deployment confirmed to have
shipped the runtime on Vercel can use `bundledRuntime: true` in place of its
manifest. For the first releases that used R2, verify and backfill the exact
manifest for each deployment before setting `complete: true`.

The report starts the grace period when a complete inventory first shows
that an object referenced by an earlier release has no retained deployment
or pending publication referencing it. It keeps staged releases, previews
and rollback targets in the inventory. Any new reference resets the timer.
An incomplete inventory or unknown deployment stops planning. The report's
default grace period is 30 days.

Run **Runtime retention scan** from GitHub Actions when reviewing the bucket.
The owner can start this read-only workflow on current main after CI passes.
The pinned inventory job checks all retained deployments and returns only
deployment IDs with validated runtime references. The planner runs separately
without provider credentials or OIDC access. Each successful scan saves a report
artifact for up to 60 days and uses the prior report from a trusted main-branch
workflow to carry forward the observed timestamps. If no report is available,
a new observation starts the grace period.

Review candidates manually against a fresh deployment inventory and pending
publications before removing eligible objects. The grace period gives open tabs
time to finish. Tabs can remain open beyond that period.

## Game-library publishing

For agent-operated unchanged demo uploads and the reviewed Queen lossless recipe, use the separately provisioned and
reviewed [game-only Runbox connection](game-publishing.md). Artwork access does
not grant game publishing access.

Game ZIPs ship separately from the app. Name each archive `<gameId>.zip`
using [the catalog](../scummvm-shell/games.json) and put game files at its
root. The public bucket must allow cross-origin GETs from ScummWEB.
Catalog downloads and artwork use `https://games.scummweb.tsilva.eu`.
The player also fetches saved ZIP links to the former official hostname through
the current hostname. It keeps existing save and browser cache identities,
including each archive's filename and query string. Keep the old hostname
serving directly from the same bucket for older clients and external links.
Keep notices under `/launcher/notices/`.
Reviewed revisions may instead select a checksum-derived immutable filename in
`data/game-downloads.json`; see [revised game downloads](game-downloads.md).
Publish and verify that object before deploying its selection, and retain the
old object for older clients. Download revisions must preserve compatible saves.

Use `dist/games` or set `SCUMMVM_GAMES_UPLOAD_DIR` to a staged payload
directory. For an additive release, publish only the selected archive, for
example Sołtys.

```sh
pnpm run publish:games --game soltys.zip
```

Existing objects are skipped by default. `--force` overwrites them.
The game publisher signs payloads with SHA-256 and avoids optional AWS chunked
checksum trailers for R2 compatibility. Archives up to 5 MiB use one PUT with
a content checksum and conditional creation unless overwriting was requested;
larger files use sequential 5 MiB multipart transfers, with per-part checksums,
progress, and conditional completion. Private owner-only receipts under ignored
`.internal/evidence/game-publishing/` retain completed parts after a failure.
Retrying the same exact archive resumes its session; changed bytes or metadata
use a different receipt. Successful completion removes the receipt. Concurrent
publishers of the same archive are rejected. Receipts contain no credentials.
Requests use a 10-second connection
timeout, a 120-second read timeout, and at most two attempts. Stage messages are
flushed immediately; SDK failures report their category and HTTP status without
provider details. After a failed transfer, check the public object before retrying.
Transfers omit the optional `Expect: 100-continue` handshake for compatibility
with HTTPS forwarding transports; TLS and payload signing remain enabled.
For a connection that repeatedly closes during SDK part uploads, an explicit
`SCUMMVM_R2_HTTP2=1` selects curl's negotiated HTTP/2 for multipart bodies.
The existing SDK signs a 15-minute URL bound to the part, length and MD5;
curl receives it over stdin with no service keys, credential environment,
redirects or persistent URL files. Only game bytes enter an owner-only temporary
file, removed after the request. TLS verification remains enabled, each request
is limited to ten minutes, and failures preserve the same upload receipt.
This option requires an HTTP/2-enabled curl; it does not select another endpoint
or credential source. Verify the completed public archive's SHA-256 as usual.
`--prune` deletes remote game objects absent locally within the selected
scope. Without `--game`, it can prune the entire game library. The
`artwork/` namespace is reserved and excluded.

The manual launcher pins the `scummvm-games` bucket and passes the R2
write pair from ScummWEB Development `/` to the publishing subprocess.
Agents require explicit authorization for that credential operation until
a compatible broker is reviewed. Rotate the scoped R2 token before expiry,
update both Development entries, verify a scoped synthetic upload, clean
it up, then revoke and verify rejection of the old token. The documented
publisher token expires **October 15, 2027**.

Verify the hosted ZIP and refresh its fingerprint before deploying a new
catalog entry with `node scripts/generate-bundled-game-files.mjs --remote TARGET`.
This refreshes only that target from the bucket, preserving other fingerprints.
Use the separate [artwork publishing flow](maintaining-scummweb.md#artwork-storage-and-publishing)
for images.

## Automatic release filtering

CI still runs on `main`. Before automatic delivery, GitHub compares the candidate
with the last confirmed promotion. Changes confined to Markdown under
`docs/`, allowlisted root documents and recognized standalone tests skip deployment.
The check considers both names of a renamed file. Mixed changes, missing history,
divergent commits and comparisons of 300 or more files follow normal delivery.
Manual and secret-change dispatches still require successful CI and bypass this filter.

## Public HTML verification

Production delivery checks Cloudflare's ordered cache rules and the
registered purge targets while staging. Promotion requires a warm HIT on
both `/` and `/compatibility`. After the targeted purge, prefer a cache hit
for the promoted release at the original Cloudflare location before expiry.
If routing changes completely, both browser contexts must return HITs for
that release in two consecutive rounds before expiry. This verifies freshness
at the new edge. A stale response blocks this fallback. The browser revalidates HTML. Query, cookie, authorization
and range requests and Next.js data and router prefetch requests must bypass shared caching.
Anonymous browser GETs with `Sec-Purpose: prefetch` can reuse warm HTML.
Cloudflare can return HTTP 503 for cold prefetches without contacting the origin.
Keep the separate live bundle check enabled.

For a read-only check, run **Production delivery** on main with only
`cache_audit` enabled. The scheduled check runs daily and validates the
last promoted version even after a documentation-only change. Neither
audit publishes or purges. Inspect the cache job summary for the release,
location, cache age and bypass checks. Review provider drift against all
affected hosts before updating the shared policy. Reuse an existing rule
when the scope and exclusions match.

## Early Hints

Keep the public asset origin in the HTML response’s preconnect `Link` header.
Cloudflare can send it in an HTTP 103 response while the page loads. A cached
response may arrive first.

## Regional privacy decision and retired asset paths

Deploy `cloudflare/privacy-prompt.mjs` as a standalone Worker on the exact
`https://scummweb.tsilva.eu/api/privacy-prompt` route. Leave development and
preview URLs, request logging and bindings off. Fail open to the Vercel
handler if the Worker is unavailable. Both implementations share the decision
function. The edge uses Cloudflare's country metadata, ignores client country
headers and returns only the two booleans. Unknown locations show the prompt.
Never cache a decision or store a location. Test with
`node --test test/privacy*.test.mjs` and check for a private, no-store JSON
response on the public URL. Compare a post-deployment hour of successful
Cloudflare requests on the exact host and path with the same production
hour in Vercel Functions. Older fallback calls can remain in longer windows.
Roll back by detaching this single route. If
changing the policy, review and release both implementations together.

The static packager maps exact retired card, artwork, manifest and touch-icon
paths to verified assets. For additional launcher WebP or PNG files, confirm the exact old
path still resolves in the published artwork manifest and verify the CDN
response type, size and digest before adding it to `scripts/legacy-asset-routes.mjs`.
Keep other paths as genuine 404s. The temporary redirects still count as
origin requests when they reach Vercel.

For verified launcher images, game social cards and the root preview, the
fallback redirects ask Cloudflare for a one-day lifetime. The browser still
revalidates. Eligibility depends on the zone rules. Keep the hostname purge on
both promotion and rollback. Check the Location against the verified object,
then check a second anonymous GET for a cache hit on eligible image paths.
Do not apply the image policy to manifests, private data or player responses.
Test with `node --test test/legacy-asset-routes.test.mjs`. After promotion,
verify temporary redirects, image types and manifest links. Invalidate stale
negative responses for the retired paths on promotion or rollback.

The generated public `/robots.txt` requests a one-day Cloudflare lifetime.
The hostname purge on promotion and rollback covers it. Verify the current
rules and check two anonymous GETs for a warm HIT in the same location.
This header does not change browser lifetimes or apply to personalized data.

The robots policy asks Meta-WebIndexer and ClaudeBot to avoid duplicate player
and query URLs and the three retired game manifests. Game pages and the sitemap
remain available. Link preview and ordinary search agents use the general policy.

### Legacy asset Worker

The `scummweb-legacy-assets` generator verifies anonymous GET and HEAD
redirects for three retired manifests, 154 launcher WebPs, seven PNGs and the exact
`/opengraph-image` path. Game-specific cards, the trailing slash variant,
root manifest, player, privacy endpoint and unknown paths stay outside its routes. Queries,
cookies, authorization, range and framework requests keep origin behavior.
The generated list is independent of route activation. Site releases alone
use the Vercel fallback on any paths without an attached Worker route.

After preparing the site, run `node --test test/runtime-legacy-worker.test.mjs`.
Run `node scripts/prepare-legacy-worker.mjs NEW_DIRECTORY` from the release
checkout. The command checks the transformed manifest, icons, root preview and artwork against
their public CDN bytes and compares the redirects with the Vercel fallback.
Use a fresh private output directory outside the checkout. Review the generated
`wrangler.json` against current zone routes. Stop on conflicts or unverified
objects. Keep development URLs, preview URLs, logging and bindings disabled.

Verify new origin redirects after promotion. Release through the registered
legacy redirect workflow after reviewing its independently generated package.
Manage routes separately. Preserve the existing mappings and attach only the
approved additions from the generated list, using Fail open so the origin can
serve them at the request limit. No wildcard routes or domain changes are needed.
Check each public URL for a 307, the exact immutable Location,
`Cache-Control: no-cache` and `X-Scummweb-Legacy: edge`. Confirm cookie and
query probes omit the marker and `/manifest.json` still returns 200.
Compare requests on the same paths in Vercel after a full traffic window.

Before changing the manifest, its icons, the preview or other existing destinations, detach
the affected Worker routes so the site release and any rollback control
their targets. Review the affected pinned digests in the generator. Regenerate
and verify before reattaching. To revert the Worker, detach only its exact
routes and confirm the origin responses. Preserve the privacy Worker.

### Public images and player cache verification

Full CDN builds compare the 21 listed brand images and root icons against both
the static build and the immutable publication before omitting the copies.
Exact temporary redirects retain old links, including the root social preview.
The game progress module and manifest keep their same-origin contracts.
Origin-only builds retain the files. A failed CDN check blocks staging.

After a successful promotion and hostname purge, run
`node scripts/verify-player-cache.mjs RUN_ID` with the numeric Production delivery
run ID. The read-only check checks both the game landing page and public
player shell. Each requires the promoted run marker, a Cloudflare hit and
browser revalidation. Query, cookie, React component and in-app browser probes
must bypass the shared HTML cache. This check never launches a game.

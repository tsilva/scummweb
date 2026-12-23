import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "yaml";

test("the pinned CLI installer runs alongside Sentry before the verified cache is saved", () => {
  const { steps } = parse(readFileSync(".github/actions/prepare-prebuilt/action.yml", "utf8")).runs;
  const install = steps.find(s => s.id === "install");
  assert.ok(install.run.includes('bash "$SHARED_STAGING_TOOLS/install-cli.sh" &'));
  assert.ok(install.run.includes('wait "$cli" || failed=1'));
  const cache = steps.find(s => s.id === "cli-cache");
  assert.ok(cache.with.key.endsWith("-${{ env.SHARED_CLI_KEY }}"));
  const save = steps.find(s => s.uses?.startsWith("actions/cache/save@"));
  assert.ok(steps.indexOf(save) > steps.indexOf(install));
  assert.ok(save.if.includes("steps.install.outputs.save == 'true'"));
});

test("staging waits for sync and promotion still requires every dependency", () => {
  const workflow = (file) => parse(readFileSync(".github/workflows/" + file + ".yml", "utf8")).jobs;
  const { publish } = workflow("production-delivery");
  assert.deepEqual(publish.needs, ["changes", "checks", "secrets"]);
  assert.match(publish.if, /needs\.checks\.result == 'success'/);
  assert.match(publish.if, /snapshot_verified == 'true'/);
  const { stage, sync: trusted, receipts: promote, promotion } = workflow("prebuilt-delivery");
  assert.match(trusted.uses, /vercel-fleet\.yml@[a-f0-9]{40}$/);
  assert.match(trusted.if, /inputs\.promote/);
  assert.equal(stage.needs, "sync");
  assert.match(stage.if, /needs\.sync\.result == 'success'/);
  assert.match(stage.uses, /workflows\/broker-r2\.yml@[a-f0-9]{40}$/);
  assert.equal(stage.permissions["id-token"], "write");
  assert.equal(trusted.uses, promotion.uses);
  assert.equal(stage.uses.split("@")[1], promotion.uses.split("@")[1]);
  assert.equal(promotion.with.operation, "promote");
  const submit = workflow("prebuilt-delivery")["verified-stage"];
  assert.deepEqual(submit.needs, ["stage", "receipts"]);
  assert.equal(submit.with.operation, "stage");
  assert.equal(submit.uses, promotion.uses);
  assert.deepEqual(promotion.needs, ["stage", "receipts", "verified-stage", "verify"]);
  assert.match(promotion.if, /needs\.receipts\.result == 'success'/);
  assert.equal(stage.secrets, undefined);
  assert.doesNotMatch(JSON.stringify(workflow("prebuilt-delivery")), /VERCEL_TOKEN/);
  for (const name of ["prepare-prebuilt", "build-prebuilt"]) {
    const action = readFileSync(".github/actions/" + name + "/action.yml", "utf8");
    assert.doesNotMatch(action, /VERCEL_TOKEN|GH_TOKEN|id-token:/);
    for (const step of parse(action).runs.steps) if (step.run) assert.equal(step.shell, "bash");
  }
  assert.deepEqual(promote.needs, ["sync", "stage", "handoff", "upload", "publish-assets"]);
  assert.match(promote.if, /needs\.sync\.result == 'success'/);
});

test("only main pushes defer Next.js compilation to production staging", () => {
  const { build } = parse(readFileSync(".github/workflows/ci.yml", "utf8")).jobs;
  const step = build.steps.find(item => item.env?.SCUMMWEB_CACHE_SOCIAL_CARDS === "1");
  for (const [event, ref, expected] of [
    ["push", "refs/heads/main", "run prepare"],
    ["push", "refs/heads/other", "build"],
    ["pull_request", "refs/pull/42/merge", "build"],
    ["merge_group", "refs/heads/gh-readonly-queue/main/example", "build"],
  ]) {
    const command = execFileSync("bash", ["-eu", "-c", 'pnpm() { echo "$*"; }\n' + step.run], {
      env: { GITHUB_EVENT_NAME: event, GITHUB_REF: ref }, encoding: "utf8",
    });
    assert.equal(command.trim(), expected);
  }
});

test("the observer is read-only and both hosted checks use the same publisher", () => {
  const jobs = name => parse(readFileSync(".github/workflows/" + name + ".yml", "utf8")).jobs;
  const { stage, handoff } = jobs("prebuilt-delivery");
  const pin = jobs("production-delivery").changes.steps[0].uses.split("@")[1];
  assert.match(pin, /^[a-f0-9]{40}$/);
  assert.deepEqual(handoff.permissions, { contents: "read", actions: "read" });
  assert.equal(handoff.steps.length, 1);
  assert.equal(handoff.steps[0].uses, "tsilva/.github/.github/actions/r2-prebuilt/observe@" + pin);
  assert.equal(handoff.steps[0].with.assets, stage.with.assets);
  const [store, verify] = jobs("public-asset-publish").publish.steps;
  const publisher = store.uses.split("@")[1];
  assert.match(publisher, /^[a-f0-9]{40}$/);
  assert.equal(store.name, "Publish and verify immutable storage");
  assert.equal(store.with.verification, "storage");
  assert.equal(verify.if, undefined);
  assert.match(store.with["public-scope"], /inputs.storage-only && 'routine' \|\| 'full'/);
  assert.equal(verify.name, "Verify the exact public manifest and files");
  assert.equal(verify.with.storage, "${{ steps.store.outputs.receipt }}");
  assert.equal(verify.with["manifest-path"], "${{ steps.store.outputs.manifest-path }}");
  assert.equal(verify.uses, "tsilva/.github/.github/actions/publish-r2-assets/verify-public@" + publisher);
  assert.equal(store.uses,
    "tsilva/.github/.github/actions/publish-r2-assets@" + publisher);
  assert.equal(jobs("lighthouse-ci").audit.with["shared-browser"], true);
});

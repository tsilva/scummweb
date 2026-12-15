import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "yaml";
import { requireSync, syncReady } from "../.github/staging/require-sync.mjs";

const env = { GITHUB_RUN_ID: "23", GITHUB_RUN_ATTEMPT: "2", GITHUB_SHA: "c".repeat(40),
  GITHUB_REPOSITORY: "tsilva/scummweb", GH_TOKEN: "fixture" };
const sync = { name: "publish / sync / sync / deliver", workflow_name: "Production delivery",
  run_id: 23, run_attempt: 2, head_sha: env.GITHUB_SHA, head_branch: "main",
  status: "completed", conclusion: "success" };
const list = (...jobs) => ({ total_count: jobs.length, jobs });

test("staging waits for the isolated sync in the same attempt and tolerates transient failures", async () => {
  const responses = [new Response(null, { status: 503 }), Response.json(list()),
    Response.json(list({ ...sync, status: "in_progress", conclusion: null })), Response.json(list(sync))];
  await requireSync(env, async (url, options) => {
    assert.equal(url, "https://api.github.com/repos/tsilva/scummweb/actions/runs/23/attempts/2/jobs?per_page=100");
    assert.equal(options.redirect, "error");
    return responses.shift();
  }, async () => {});
  assert.equal(responses.length, 0);
});

test("sync evidence must be unique, complete, successful and bound to this delivery", async () => {
  for (const change of [{ run_attempt: 1 }, { run_id: 24 }, { head_sha: "b".repeat(40) }, { head_branch: "other" },
    { workflow_name: "CI" }, { conclusion: "cancelled" }, { conclusion: "failure" }, { conclusion: "skipped" }]) {
    assert.throws(() => syncReady(list({ ...sync, ...change }), env));
  }
  assert.throws(() => syncReady(list(sync, sync), env));
  assert.throws(() => syncReady({ ...list(sync), total_count: 101 }, env));
  await assert.rejects(requireSync(env, async () => new Response(null, { status: 403 })), /Cannot verify/);
  await assert.rejects(requireSync(env, async () => Response.json(list()), async () => {}), /Missing runtime sync/);
});

test("only runner setup overlaps sync and promotion still requires every dependency", () => {
  const workflow = (file) => parse(readFileSync(".github/workflows/" + file + ".yml", "utf8")).jobs;
  const { publish } = workflow("production-delivery");
  assert.deepEqual(publish.needs, ["changes", "checks", "secrets"]);
  assert.match(publish.if, /needs\.checks\.result == 'success'/);
  assert.match(publish.if, /snapshot_verified == 'true'/);
  const { stage, sync: trusted, promote } = workflow("prebuilt-delivery");
  assert.match(trusted.uses, /production-runtime-sync\.yml@[a-f0-9]{40}$/);
  assert.match(trusted.if, /inputs\.promote/);
  assert.equal(stage.permissions["id-token"], undefined);
  assert.match(stage.uses, /workflows\/r2-prebuilt\.yml@[a-f0-9]{40}$/);
  const pin = stage.uses.split("@")[1];
  const { verify } = workflow("prebuilt-delivery");
  assert.equal(verify.steps[0].uses, "tsilva/.github/.github/actions/r2-prebuilt/verify@" + pin);
  assert.equal(workflow("production-delivery").changes.steps[0].uses,
    "tsilva/.github/.github/actions/r2-prebuilt/changes@" + pin);
  assert.deepEqual(Object.keys(stage.secrets), ["VERCEL_TOKEN"]);
  for (const name of ["prepare-prebuilt", "build-prebuilt"]) {
    const action = readFileSync(".github/actions/" + name + "/action.yml", "utf8");
    assert.doesNotMatch(action, /VERCEL_TOKEN|GH_TOKEN|id-token:/);
    for (const step of parse(action).runs.steps) if (step.run) assert.equal(step.shell, "bash");
  }
  assert.deepEqual(promote.needs, ["sync", "stage", "handoff", "verify", "upload", "publish-assets"]);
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

test("the read-only observer and publisher follow the staging revision", () => {
  const jobs = name => parse(readFileSync(".github/workflows/" + name + ".yml", "utf8")).jobs;
  const { stage, handoff } = jobs("prebuilt-delivery");
  const pin = stage.uses.split("@")[1];
  assert.deepEqual(handoff.permissions, { contents: "read", actions: "read" });
  assert.equal(handoff.steps.length, 1);
  assert.equal(handoff.steps[0].uses, "tsilva/.github/.github/actions/r2-prebuilt/observe@" + pin);
  assert.equal(handoff.steps[0].with.assets, stage.with.assets);
  assert.equal(jobs("public-asset-publish").publish.steps[0].uses,
    "tsilva/.github/.github/actions/publish-r2-assets@" + pin);
  assert.equal(jobs("lighthouse-ci").audit.with["shared-browser"], true);
});

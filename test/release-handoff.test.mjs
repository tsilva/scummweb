import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "yaml";
import { selectHandoff, awaitHandoff } from "../.github/staging/release-handoff.mjs";

const { jobs } = parse(readFileSync(".github/workflows/prebuilt-delivery.yml", "utf8"));
const sha = "a".repeat(40);
const digest = "b".repeat(64);
const env = { GITHUB_REPOSITORY: "tsilva/scummweb", GH_TOKEN: "fixture", GITHUB_RUN_ID: "43",
  GITHUB_RUN_ATTEMPT: "2", GITHUB_SHA: sha, SCUMMWEB_IMMUTABLE_CATALOG: "all" };
const ref = { id: 43, head_sha: sha, head_branch: "main", repository_id: 1194484994, head_repository_id: 1194484994 };
const maps = { id: 1, name: "sentry-maps-43-2.age", expired: false, size_in_bytes: 30,
  digest: "sha256:" + digest, workflow_run: ref };
const assets = { ...maps, id: 2, name: `scummweb-public-assets-${sha}-2-${digest}-true` };
const list = (...artifacts) => ({ total_count: artifacts.length, artifacts });
const expected = { "sentry-artifact": "1", "public-assets": "2", manifest: digest, incremental: "true" };

test("only complete, unique artifacts for this exact run and attempt start publication", () => {
  assert.deepEqual(selectHandoff(list(maps, assets), env), expected);
  assert.deepEqual(selectHandoff(list(maps), { ...env, SCUMMWEB_IMMUTABLE_CATALOG: "" }), { "sentry-artifact": "1" });
  assert.equal(selectHandoff(list(maps, { ...assets, name: assets.name.replace("-2-", "-20-") }), env), null);
  for (const change of [{ id: 44 }, { head_branch: "other" }, { head_sha: "c".repeat(40) }, { head_repository_id: 2 }]) {
    assert.throws(() => selectHandoff(list(maps, { ...assets, workflow_run: { ...ref, ...change } }), env));
  }
  for (const batch of [list(maps, assets, assets), list(maps, maps, assets), { ...list(maps, assets), total_count: 3 },
    list(maps, { ...assets, name: assets.name + "x" }), list({ ...maps, expired: true }, assets)]) {
    assert.throws(() => selectHandoff(batch, env));
  }
});

test("discovery tolerates publication races but stops on failed staging or denied access", async () => {
  const pause = async () => {};
  const sequence = [null, { jobs: [] }, list(maps), list(maps, assets)];
  const read = async () => sequence[0] ? Response.json(sequence.shift()) : new Response(sequence.shift(), { status: 503 });
  assert.deepEqual(await awaitHandoff(env, read, pause), expected);
  const failure = { jobs: [{ name: "publish / stage / build", status: "completed", conclusion: "failure" }] };
  await assert.rejects(awaitHandoff(env, async url => Response.json(url.includes("/jobs") ? failure : list()), pause),
    /Staging failed/);
  await assert.rejects(awaitHandoff(env, async () => new Response(null, { status: 403 }), pause), /Cannot read/);
});

test("read-only handoff cannot promote until the final staging outputs agree", () => {
  assert.equal(jobs.handoff.needs, "sync");
  assert.deepEqual(jobs.handoff.permissions, { actions: "read", contents: "read" });
  assert.equal(jobs.upload.needs, "handoff");
  assert.equal(jobs["publish-assets"].needs, "handoff");
  assert.deepEqual(jobs["verified-stage"].needs, ["stage", "receipts"]);
  assert.deepEqual(jobs.verify.needs, ["verified-stage", "stage", "publish-assets"]);
  const gate = jobs.receipts.steps[0];
  const full = { manifestSha256: digest, assets: 3, reused: 2, uploaded: 1, mode: "full", publicChecks: 3, fetched: 3, carried: 0 };
  const storage = { ...full, mode: "storage", publicChecks: 0 };
  const check = changes => execFileSync("bash", ["-c", gate.run], { stdio: "pipe", env: {
    PATH: process.env.PATH, STORAGE_ONLY: "false", R2: JSON.stringify(full),
    MAPS: "1", SENT_MAPS: "1", ASSETS: "2", SENT_ASSETS: "2", DIGEST: digest, SENT_DIGEST: digest,
    DELTA: "true", SENT_DELTA: "true", PUBLISH: "success", SCUMMWEB_IMMUTABLE_CATALOG: "all", ...changes,
  } });
  check({});
  const delta = { ...full, fetched: 1, carried: 2 };
  check({ STORAGE_ONLY: "true", R2: JSON.stringify(delta) });
  check({ STORAGE_ONLY: "true" });
  assert.throws(() => check({ R2: JSON.stringify(delta) }));
  assert.throws(() => check({ STORAGE_ONLY: "true", R2: JSON.stringify(storage) }));
  assert.throws(() => check({ STORAGE_ONLY: "true", R2: JSON.stringify({ ...delta, fetched: 0, carried: 3 }) }));
  assert.throws(() => check({ R2: JSON.stringify(storage) }));
  for (const edit of [{ manifestSha256: "wrong" }, { publicChecks: 2 }, { reused: 1 }, { uploaded: -1, reused: 4 }]) {
    assert.throws(() => check({ R2: JSON.stringify({ ...full, ...edit }) }));
  }
  for (const mismatch of [{ SENT_MAPS: "3" }, { SENT_ASSETS: "4" }, { SENT_DIGEST: "f".repeat(64) },
    { SENT_DELTA: "false" }, { PUBLISH: "skipped" }]) assert.throws(() => check(mismatch));
  check({ SCUMMWEB_IMMUTABLE_CATALOG: "", ASSETS: "", SENT_ASSETS: "", DIGEST: "", SENT_DIGEST: "",
    DELTA: "", SENT_DELTA: "", PUBLISH: "skipped" });
});

test("completed shared staging cannot publish a partial artifact pair or wait forever", async () => {
  const stage = { name: "publish / stage / build", status: "completed", conclusion: "success" };
  let reads = 0;
  const request = async url => {
    if (url.includes("/jobs")) return Response.json({ jobs: [stage] });
    reads++;
    return Response.json(list(maps));
  };
  await assert.rejects(awaitHandoff(env, request, async () => {}), /Missing required release artifacts/);
  assert.ok(reads > 1 && reads < 10, "allow a short propagation delay after shared staging");
});

test("an inconsistent count during upload is retried but never authorizes publication", async () => {
  for (const count of [1, 3]) {
    const partial = { ...list(maps, assets), total_count: count };
    const delays = [];
    let reads = 0;
    const read = async () => Response.json(++reads === 1 ? partial : list(maps, assets));
    assert.deepEqual(await awaitHandoff(env, read, async value => delays.push(value)), expected);
    assert.deepEqual(delays, [20000, 1500]);
    assert.equal(reads, 2);
    reads = 0;
    await assert.rejects(awaitHandoff(env, async () => {
      reads++;
      return Response.json(partial);
    }, async () => {}), /Incomplete artifact list/);
    assert.equal(reads, 4);
  }
  await assert.rejects(awaitHandoff(env, async () => Response.json({ ...list(maps, assets), total_count: 101 }),
    async () => {}), /Incomplete artifact list/);
});

test("the classifier follows the registered observer and both hosted publisher steps share the reviewed pin", () => {
  const revision = jobs.handoff.steps[0].uses.split("@")[1];
  assert.match(revision, /^[0-9a-f]{40}$/);
  assert.equal(revision, "80d3ba6db89ed975a3c9abe44798f1b35bcf8113");
  const publisher = "f1e8a12df2d794978cba945da202128d858d5f94";
  for (const [file, job, id] of [
    ["production-delivery", "changes", "diff"],
    ["public-asset-publish", "publish", "store"],
    ["public-asset-publish", "publish", "publish"],
  ]) {
    const workflow = parse(readFileSync(`.github/workflows/${file}.yml`, "utf8"));
    const step = workflow.jobs[job].steps.find(step => step.id === id);
    assert.equal(step.uses.split("@")[1], id === "diff" ? revision : publisher, `${file} / ${id}`);
  }
});

test("the production snapshot is independent of the application and covers current files", () => {
  const ci = parse(readFileSync(".github/workflows/ci.yml", "utf8"));
  const snapshot = ci.jobs["production-scan"];
  assert.equal(snapshot.name, "Production snapshot");
  assert.equal(snapshot.needs, undefined);
  assert.equal(snapshot.with.current_files, true);
  assert.equal(snapshot.uses.split("@")[1], jobs.handoff.steps[0].uses.split("@")[1]);
  assert.ok(ci.jobs["application-check"].needs.includes("production-scan"));
});

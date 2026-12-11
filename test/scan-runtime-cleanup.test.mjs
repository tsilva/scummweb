import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { collectRuntimeInventory } from "../scripts/scan-runtime-cleanup.mjs";
import { planRuntimeCleanup } from "../scripts/plan-runtime-cleanup.mjs";

const legacy = JSON.parse(await readFile(new URL("../data/runtime-publications/legacy-deployments.json", import.meta.url), "utf8"));
const [id, publication] = Object.entries(legacy).find(([, source]) => source.manifestSha256);
const [bundledId, bundled] = Object.entries(legacy).find(([, source]) => source.bundledRuntime);
const active = {
  uid: "dpl_current",
  name: "scummweb",
  meta: { scummwebRuntimeManifest: publication.manifestSha256 },
};
const old = { uid: id, name: "scummweb", meta: { githubCommitSha: publication.sha } };
const beforeR2 = { uid: bundledId, name: "scummweb", meta: { githubCommitSha: bundled.sha } };

function response(deployments, next) {
  return Response.json({ deployments, pagination: { count: deployments.length, next } });
}

test("post-deploy and daily scans include all pages, preserving old rollbacks", async () => {
  const request = async (url, options) => {
    assert.equal(url.origin, "https://api.vercel.com");
    assert.equal(url.searchParams.get("projectId"), "prj_I5MH0YVxKnamBHxfmq46QAVANJkt");
    assert.equal(url.searchParams.has("state"), false);
    assert.equal(options.headers.Authorization, "Bearer fixture-token");
    assert.equal(options.redirect, "error");
    return url.searchParams.get("until") === "123" ?
      response([old, beforeR2]) : response([active], "123");
  };
  const existing = await collectRuntimeInventory({ token: "fixture-token", request, expectedDeployment: active.uid, observedAt: 1000 });
  const first = planRuntimeCleanup(existing);
  const daily = await collectRuntimeInventory({ token: "fixture-token", request, observedAt: 1001 });
  const followup = planRuntimeCleanup(daily, first.state);
  assert.equal(first.candidates.length, 0);
  assert.equal(followup.candidates.length, 0);
  assert.equal(Object.keys(followup.state.keys).length, 58);
  assert.equal(daily.deployments.length, 3);
});

test("unknown deployments and repeated pagination fail the whole scan", async () => {
  const scan = (request, more = {}) => collectRuntimeInventory({ token: "fixture-token", request, ...more });
  await assert.rejects(scan(() => response([{ uid: "dpl_unknown", name: "scummweb" }])), /Unknown manifest/);
  await assert.rejects(scan(() => response([active], 123)), /duplicate|advance/i);
  await assert.rejects(scan(() => response([active]), { expectedDeployment: "dpl_missing" }), /Newly promoted/);
  await assert.rejects(scan(() => new Response(null, { status: 403 })), /inventory request failed/);
});

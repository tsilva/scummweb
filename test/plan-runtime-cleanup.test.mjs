import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { planRuntimeCleanup } from "../scripts/plan-runtime-cleanup.mjs";

const project = "prj_I5MH0YVxKnamBHxfmq46QAVANJkt";
const day = 86_400_000;
const epoch = Date.UTC(2026, 11, 11);
const hash = (value) => createHash("sha256").update(value).digest("hex");

function deployment(id, wasm, source) {
  const assets = [
    { path: "scummvm.wasm", sha: hash(wasm), key: `runtime/${hash(wasm)}-scummvm.wasm`, size: 12 },
    { path: "data/plugins/libsky.so", sha: hash("shared"), key: `runtime/${hash("shared")}-libsky.wasm`, size: 4 },
    { path: "doc/scummvm-source.zip", sha: hash(source), key: `runtime/${hash(source)}-scummvm-source.zip`, size: 8 },
  ];
  const manifestSha256 = hash(JSON.stringify(assets));
  return {
    id, manifestSha256,
    manifest: { version: 1, origin: "https://games.scummweb.tsilva.eu", files: 3, bytes: 24, manifestSha256, assets },
  };
}

const oldBuild = deployment("dpl_old", "old core", "old source");
const newBuild = deployment("dpl_new", "new core", "new source");
const inventory = (days, deployments, pending = []) => ({ project, complete: true, observedAt: epoch + days * day, deployments, pending });

test("a rollback, preview or staged deployment protects its assets regardless of age", () => {
  const earlier = planRuntimeCleanup(inventory(0, [oldBuild, newBuild]));
  const later = planRuntimeCleanup(inventory(90, [
    { ...oldBuild, state: "READY", aliases: [], isRollbackCandidate: false, target: "preview" },
    newBuild,
  ]), earlier.state);
  assert.deepEqual(later.candidates, []);
  assert.ok(Object.values(later.state.keys).every((since) => since === null));
});

test("grace begins when the last deployment disappears, and shared plugins remain protected", () => {
  const earlier = planRuntimeCleanup(inventory(0, [oldBuild, newBuild]));
  const firstAbsent = planRuntimeCleanup(inventory(90, [newBuild]), earlier.state);
  assert.deepEqual(firstAbsent.candidates, []);
  assert.deepEqual(planRuntimeCleanup(inventory(119, [newBuild]), firstAbsent.state).candidates, []);
  const ready = planRuntimeCleanup(inventory(120, [newBuild]), firstAbsent.state);
  assert.deepEqual(ready.candidates.map(({ key }) => key).sort(),
    [oldBuild.manifest.assets[0].key, oldBuild.manifest.assets[2].key].sort());
  assert.equal(ready.state.keys[newBuild.manifest.assets[1].key], null);
});

test("an in-flight reuse resets the timer and new pending files never become cleanup candidates", () => {
  const initial = planRuntimeCleanup(inventory(0, [oldBuild, newBuild]));
  const firstAbsent = planRuntimeCleanup(inventory(1, [newBuild]), initial.state);
  const unseen = deployment("dpl_pending", "brand new build", "brand new source");
  const pending = planRuntimeCleanup(inventory(32, [newBuild], [oldBuild, unseen]), firstAbsent.state);
  assert.deepEqual(pending.candidates, []);
  assert.equal(pending.state.keys[oldBuild.manifest.assets[0].key], null);
  assert.equal(Object.hasOwn(pending.state.keys, unseen.manifest.assets[0].key), false);
  assert.deepEqual(planRuntimeCleanup(inventory(64, [newBuild]), pending.state).candidates, []);
});

test("partial inventory, an unknown deployment or a changed manifest prevents a report", () => {
  assert.throws(() => planRuntimeCleanup({ ...inventory(0, [newBuild]), complete: false }), /Incomplete/);
  assert.throws(() => planRuntimeCleanup(inventory(0, [newBuild, { id: "dpl_unknown" }])), /Missing/);
  assert.throws(() => planRuntimeCleanup(inventory(0, [{ ...newBuild, manifestSha256: hash("invalid") }])), /recorded hash/);
  assert.throws(() => planRuntimeCleanup(inventory(0, [newBuild, newBuild])), /duplicate deployment/);
  assert.doesNotThrow(() => planRuntimeCleanup(inventory(0, [newBuild, { id: "dpl_legacy", bundledRuntime: true }])));
});

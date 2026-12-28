import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";

const project = "prj_I5MH0YVxKnamBHxfmq46QAVANJkt";
const origin = "https://games.scummweb.tsilva.eu";
const day = 86_400_000;
const digest = /^[a-f0-9]{64}$/;
const pathPattern = /^(?:scummvm\.wasm|data\/plugins\/lib[a-z0-9_]+\.so|doc\/scummvm-source\.zip)$/;
const keyPattern = /^runtime\/[a-f0-9]{64}-(?:(?:scummvm|lib[a-z0-9_]+)\.wasm|scummvm-source\.zip)$/;

export function keysFromManifest(manifest, expectedHash) {
  assert.ok(digest.test(expectedHash), "Missing trusted deployment manifest hash");
  assert.ok(manifest?.version === 1 && manifest.origin === origin && Array.isArray(manifest.assets) && manifest.assets.length > 0,
    "Missing or invalid deployment runtime manifest");
  const paths = new Set();
  const assets = manifest.assets.map(({ path, sha, key, size }) => {
    assert.ok(pathPattern.test(path) && !paths.has(path) && digest.test(sha) && Number.isSafeInteger(size) && size > 0,
      "Invalid or duplicate manifest asset");
    paths.add(path);
    assert.equal(key, `runtime/${sha}-${basename(path).replace(/\.so$/, ".wasm")}`);
    return { path, sha, key, size };
  });
  assert.ok(paths.has("scummvm.wasm") && paths.has("doc/scummvm-source.zip") && paths.size >= 3, "Incomplete runtime manifest");
  assert.equal(assets.length, manifest.files);
  assert.equal(assets.reduce((total, asset) => total + asset.size, 0), manifest.bytes);
  const actualHash = createHash("sha256").update(JSON.stringify(assets)).digest("hex");
  assert.equal(actualHash, manifest.manifestSha256);
  assert.equal(actualHash, expectedHash, "Deployment runtime manifest differs from its recorded hash");
  return assets.map(({ key }) => key);
}

// The caller must supply a complete snapshot of every retained deployment and
// every in-flight publication. This planner never contacts the bucket.
export function planRuntimeCleanup(inventory, previous, graceDays = 30) {
  assert.ok(inventory?.project === project && inventory.complete === true, "Incomplete ScummWEB deployment inventory");
  const { observedAt, deployments, pending } = inventory;
  assert.ok(Number.isSafeInteger(observedAt) && observedAt > 0, "Invalid inventory timestamp");
  assert.ok(Number.isSafeInteger(graceDays) && graceDays > 0 && Number.isSafeInteger(graceDays * day), "Invalid grace period");
  assert.ok(Array.isArray(deployments) && deployments.length > 0 && Array.isArray(pending), "Missing retained deployments or pending inventory");
  const deploymentIds = new Set();
  const referenced = new Set();

  for (const deployment of deployments) {
    assert.ok(/^dpl_[a-zA-Z0-9]+$/.test(deployment.id) && !deploymentIds.has(deployment.id), "Invalid or duplicate deployment");
    deploymentIds.add(deployment.id);
    // Verified bundled deployments have no R2 references. Missing
    // manifests on unknown deployments must stop cleanup.
    if (deployment.bundledRuntime === true && !deployment.manifest && !deployment.manifestSha256) continue;
    for (const key of keysFromManifest(deployment.manifest, deployment.manifestSha256)) referenced.add(key);
  }

  const pendingKeys = new Set(pending.flatMap(({ manifest, manifestSha256 }) => keysFromManifest(manifest, manifestSha256)));
  const priorKeys = previous?.keys ?? {};
  if (previous) {
    assert.ok(previous.version === 1 && previous.project === project && Number.isSafeInteger(previous.observedAt) &&
      previous.observedAt > 0 && previous.observedAt < observedAt &&
      previous.keys && typeof previous.keys === "object" && !Array.isArray(previous.keys), "Invalid prior cleanup state");
  }
  const keys = {};
  const candidates = [];
  for (const [key, since] of Object.entries(priorKeys).sort()) {
    assert.ok(keyPattern.test(key) && (since === null || (Number.isSafeInteger(since) && since > 0 && since <= previous.observedAt)),
      "Invalid prior runtime key or retirement timestamp");
    const absentSince = referenced.has(key) || pendingKeys.has(key) ? null : (since ?? observedAt);
    keys[key] = absentSince;
    if (absentSince !== null && observedAt - absentSince >= graceDays * day) candidates.push({ key, absentSince });
  }
  for (const key of [...referenced].sort()) keys[key] = null;
  return { graceDays, candidates, state: { version: 1, project, observedAt, keys } };
}

if (import.meta.main) {
  const [inventory, previous, graceDays = "30"] = process.argv.slice(2);
  assert.ok(inventory && process.argv.length <= 5, "Usage: plan-runtime-cleanup.mjs INVENTORY [PREVIOUS_REPORT|-] [GRACE_DAYS]");
  const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));
  const prior = previous && previous !== "-" ? (await readJson(previous)).state : undefined;
  console.log(JSON.stringify(planRuntimeCleanup(await readJson(inventory), prior, Number(graceDays)), null, 2));
}

import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { planRuntimeCleanup } from "./plan-runtime-cleanup.mjs";
import { publicationByDigest } from "./runtime-publication.mjs";

const project = "prj_I5MH0YVxKnamBHxfmq46QAVANJkt";
const publications = new URL("../data/runtime-publications/", import.meta.url);
const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));

export async function collectRuntimeInventory({ references, observedAt, request }) {
  assert.ok(references && typeof references === "object" && !Array.isArray(references),
    "Missing broker inventory");
  const entries = Object.entries(references);
  assert.ok(entries.length > 0 && entries.length <= 1000, "Invalid broker inventory size");
  const legacy = await readJson(new URL("legacy-deployments.json", publications));
  const deployments = [];
  const manifests = new Map();
  for (const [id, manifestSha256] of entries) {
    assert.match(id, /^dpl_[A-Za-z0-9]{1,80}$/);
    if (manifestSha256 === "bundled") {
      assert.equal(legacy[id]?.bundledRuntime, true, "Unknown bundled runtime");
      deployments.push({ id, bundledRuntime: true });
      continue;
    }
    assert.match(manifestSha256, /^[a-f0-9]{64}$/, "Unknown manifest");
    if (!manifests.has(manifestSha256)) {
      const manifest = await publicationByDigest(manifestSha256, { request });
      assert.equal(manifest.manifestSha256, manifestSha256);
      manifests.set(manifestSha256, manifest);
    }
    deployments.push({ id, manifestSha256, manifest: manifests.get(manifestSha256) });
  }
  // The trusted inventory includes staged deployments. No deletion lease is granted.
  return { complete: true, project, observedAt: observedAt ?? Date.now(), deployments, pending: [] };
}

if (import.meta.main) {
  const [reportPath, priorReport] = process.argv.slice(2);
  assert.ok(reportPath && process.argv.length <= 4, "Usage: scan-runtime-cleanup.mjs REPORT [PRIOR_REPORT]");
  const inventory = await collectRuntimeInventory({ references: JSON.parse(process.env.RUNTIME_INVENTORY) });
  const previous = priorReport ? (await readJson(priorReport)).state : undefined;
  assert.ok(!priorReport || previous, "Missing previous scan state");
  const plan = planRuntimeCleanup(inventory, previous, 30);
  const report = {
    deployments: inventory.deployments.length,
    protected: Object.values(plan.state.keys).filter((since) => since === null).length,
    ...plan,
  };
  await writeFile(reportPath, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  console.log(`Scanned ${report.deployments} deployments, protected ${report.protected} runtime objects, and found ${report.candidates.length} candidates after a 30-day grace period. Read-only scan.`);
}

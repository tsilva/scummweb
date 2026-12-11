import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { planRuntimeCleanup } from "./plan-runtime-cleanup.mjs";

const project = "prj_I5MH0YVxKnamBHxfmq46QAVANJkt";
const team = "team_eE2Iv7IMqPOx8ZVN2xNfR2f0";
const publications = new URL("../data/runtime-publications/", import.meta.url);
const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));

export async function collectRuntimeInventory({ token, request = fetch, expectedDeployment, observedAt }) {
  assert.ok(token, "Missing Vercel inventory access");
  const legacy = await readJson(new URL("legacy-deployments.json", publications));
  const deployments = [];
  const ids = new Set();
  const manifests = new Map();
  let until;
  do {
    const url = new URL("https://api.vercel.com/v7/deployments");
    url.search = new URLSearchParams({ projectId: project, teamId: team, limit: "100" });
    if (until) url.searchParams.set("until", String(until));
    const response = await request(url, {
      headers: { Authorization: `Bearer ${token}` }, redirect: "error", signal: AbortSignal.timeout(15_000),
    });
    assert.equal(response.status, 200, "Vercel inventory request failed");
    const page = await response.json();
    assert.ok(Array.isArray(page.deployments) && page.pagination?.count === page.deployments.length,
      "Incomplete deployment page");
    for (const deployment of page.deployments) {
      const { uid: id, projectId, name, meta } = deployment;
      assert.ok(/^dpl_[A-Za-z0-9]+$/.test(id) && name === "scummweb" &&
        (projectId === undefined || projectId === project), "Unexpected deployment inventory entry");
      assert.ok(!ids.has(id), "Duplicate deployment inventory entry");
      ids.add(id);
      const old = legacy[id];
      if (old) assert.equal(meta?.scummwebBuildCommit ?? meta?.githubCommitSha, old.sha, "Unexpected legacy deployment revision");
      if (old?.bundledRuntime && !meta?.scummwebRuntimeManifest) {
        deployments.push({ id, bundledRuntime: true });
        continue;
      }
      const manifestSha256 = meta?.scummwebRuntimeManifest ?? old?.manifestSha256;
      assert.match(manifestSha256 ?? "", /^[a-f0-9]{64}$/, `Unknown manifest for retained deployment ${id}`);
      if (!manifests.has(manifestSha256)) {
        manifests.set(manifestSha256, await readJson(new URL(`${manifestSha256}.json`, publications)));
      }
      deployments.push({ id, manifestSha256, manifest: manifests.get(manifestSha256) });
    }
    const next = page.pagination.next == null ? null : Number(page.pagination.next);
    assert.ok(next == null || (Number.isSafeInteger(next) && next > 0 && (!until || next < until) && page.deployments.length > 0),
      "Vercel pagination did not advance");
    until = next;
  } while (until);
  if (expectedDeployment) assert.ok(ids.has(expectedDeployment), "Newly promoted deployment missing from inventory");
  // This scan is read-only. Vercel's inventory includes staged deployments.
  // A deletion executor also needs a publication lease before Vercel staging.
  return { complete: true, project, observedAt: observedAt ?? Date.now(), deployments, pending: [] };
}

if (import.meta.main) {
  const [reportPath, priorReport] = process.argv.slice(2);
  assert.ok(reportPath && process.argv.length <= 4, "Usage: scan-runtime-cleanup.mjs REPORT [PRIOR_REPORT]");
  const inventory = await collectRuntimeInventory({ token: process.env.VERCEL_TOKEN, expectedDeployment: process.env.EXPECTED_DEPLOYMENT });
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

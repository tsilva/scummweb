import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { collectRuntimeInventory } from "../scripts/scan-runtime-cleanup.mjs";
import { planRuntimeCleanup } from "../scripts/plan-runtime-cleanup.mjs";

const legacy = JSON.parse(await readFile(new URL("../data/runtime-publications/legacy-deployments.json", import.meta.url), "utf8"));
const [id, publication] = Object.entries(legacy).find(([, source]) => source.manifestSha256);
const [bundledId] = Object.entries(legacy).find(([, source]) => source.bundledRuntime);
const references = { dpl_current: publication.manifestSha256, [id]: publication.manifestSha256, [bundledId]: "bundled" };

test("the broker inventory preserves old rollbacks and shared runtime objects", async () => {
  const existing = await collectRuntimeInventory({ references, observedAt: 1000 });
  const first = planRuntimeCleanup(existing);
  const daily = await collectRuntimeInventory({ references, observedAt: 1001 });
  const followup = planRuntimeCleanup(daily, first.state);
  assert.equal(first.candidates.length, 0);
  assert.equal(followup.candidates.length, 0);
  assert.equal(Object.keys(followup.state.keys).length, 58);
  assert.equal(daily.deployments.length, 3);
});

test("incomplete, malformed or unknown references stop the scan", async () => {
  for (const invalid of [undefined, [], {}, { dpl_other: "bundled" }, { dpl_other: "../bad" },
    { bad: publication.manifestSha256 }, { dpl_missing: "0".repeat(64) }]) {
    await assert.rejects(collectRuntimeInventory({ references: invalid, request: async () => new Response(null, { status: 404 }) }));
  }
});

test("only the broker has provider access", async () => {
  const workflow = await readFile(new URL("../.github/workflows/runtime-cleanup.yml", import.meta.url), "utf8");
  const planner = await readFile(new URL("../scripts/scan-runtime-cleanup.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(workflow + planner, /VERCEL_TOKEN|api\.vercel\.com/);
  assert.match(workflow, /vercel-fleet\.yml@[a-f0-9]{40}\n/);
  assert.match(workflow, /operation: inventory/);
  assert.doesNotMatch(workflow.split("\n  scan:\n")[1], /id-token: write|environment:/);
});

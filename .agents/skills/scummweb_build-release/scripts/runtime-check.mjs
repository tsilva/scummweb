// Read-only. CI is the only publisher.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runtimeManifest, verifyPublicAssets } from "../../../../scripts/externalize-runtime.mjs";
import { publicationByDigest } from "../../../../scripts/runtime-publication.mjs";

const [mode, input, ...extra] = process.argv.slice(2);
if (!["plan", "check", "live", "live-proof"].includes(mode) || !input || extra.length) {
  throw new Error("Usage: node runtime-check.mjs plan|check|live BUNDLE or live-proof PROOF.json");
}
const root = fileURLToPath(new URL("../../../../", import.meta.url));
let plan;
if (mode === "live-proof") {
  const proof = JSON.parse(readFileSync(input, "utf8"));
  assert.equal(proof.sha, execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim());
  plan = proof.publication;
  console.log("CI", proof.sha, proof.run, proof.attempt);
} else {
  const bundle = resolve(input);
  execFileSync(process.execPath, ["scripts/manage_scummvm_assets.mjs", "validate", bundle],
    { cwd: root, stdio: "inherit" });
  plan = await runtimeManifest(bundle);
}
const publication = await publicationByDigest(plan.manifestSha256, { allowMissing: mode === "plan" });
if (publication) assert.deepEqual(publication, plan);
if (mode === "live" || mode === "live-proof") {
  const response = await fetch("https://scummweb.tsilva.eu/runtime-storage.json", {
    redirect: "error", signal: AbortSignal.timeout(30_000),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), publication);
  const { assets, version, ...receipt } = publication;
  assert.equal(version, 1);
  assert.deepEqual(await verifyPublicAssets(assets), receipt);
}
console.log(JSON.stringify({ mode, needsPublication: !publication,
  manifestSha256: plan.manifestSha256, files: plan.files, bytes: plan.bytes }));

// Read-only release checks. Only the repository's --verify-public command writes receipts.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  publishedRuntime, runtimeNeedsPublication, runtimePlan, verifyPublicRuntime,
} from "../../../../scripts/externalize-runtime.mjs";

const [mode, directory, ...extra] = process.argv.slice(2);
if (!["plan", "check", "live"].includes(mode) || !directory || extra.length) {
  throw new Error("Usage: node runtime-check.mjs plan|check|live BUNDLE");
}

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const read = path => JSON.parse(readFileSync(resolve(root, path), "utf8"));
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const bundle = resolve(directory);
execFileSync(process.execPath, ["scripts/manage_scummvm_assets.mjs", "validate", bundle],
  { cwd: root, stdio: "inherit" });

const receipt = read("data/runtime-storage.json");
assert.match(receipt.manifestSha256, /^[a-f0-9]{64}$/);
const publication = read(`data/runtime-publications/${receipt.manifestSha256}.json`);
const { assets, version, ...summary } = publication;
assert.equal(version, 1);
assert.deepEqual(summary, receipt);
assert.equal(assets.length, receipt.files);
assert.equal(assets.reduce((sum, asset) => sum + asset.size, 0), receipt.bytes);
assert.equal(sha256(JSON.stringify(assets)), receipt.manifestSha256);

if (mode === "plan") {
  const plan = await runtimePlan(bundle);
  const previous = new Set(assets.map(asset => asset.key));
  console.log(JSON.stringify({
    needsPublication: await runtimeNeedsPublication(bundle, receipt),
    receiptSha256: receipt.manifestSha256,
    manifestSha256: sha256(JSON.stringify(plan)),
    compiledJsSha256: sha256(readFileSync(resolve(bundle, "scummvm.js"))),
    files: plan.length,
    bytes: plan.reduce((sum, asset) => sum + asset.size, 0),
    // Older releases may already have stored these keys. Confirm absence in R2.
    newToReceipt: plan.filter(asset => !previous.has(asset.key)),
  }, null, 2));
} else {
  const published = await publishedRuntime(bundle);
  assert.deepEqual(published.assets, assets);
  if (mode === "live") {
    const response = await fetch("https://scummweb.tsilva.eu/runtime-storage.json", {
      redirect: "error", signal: AbortSignal.timeout(30_000),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), publication);
    assert.deepEqual(await verifyPublicRuntime(bundle), receipt);
  }
  console.log(mode, receipt.manifestSha256, receipt.files, "files,", receipt.bytes, "bytes");
}

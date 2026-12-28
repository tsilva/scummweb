import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { runtimeManifest, runtimeNeedsPublication } from "./externalize-runtime.mjs";

export async function proofFor(directory, { sha, run, attempt }) {
  assert.match(sha, /^[a-f0-9]{40}$/);
  for (const id of [run, attempt]) assert.match(id, /^[1-9][0-9]*$/);
  const info = JSON.parse(await readFile(directory + "/source-info.json", "utf8"));
  const glue = info.corresponding_source.runtime_sha256["scummvm.js"];
  assert.match(glue, /^[a-f0-9]{64}$/);
  return { sha, run, attempt, glue, publication: await runtimeManifest(directory) };
}

export async function validateProof(directory, identity, proof) {
  assert.deepEqual(proof, await proofFor(directory, identity), "Staged runtime differs from the exact CI build");
}

if (import.meta.main) {
  const [mode, directory, file] = process.argv.slice(2);
  const { GITHUB_SHA: sha, GITHUB_RUN_ID: run, GITHUB_RUN_ATTEMPT: attempt,
    CI_RUN_ID, CI_ATTEMPT, GITHUB_OUTPUT } = process.env;
  if (mode === "plan") {
    const proof = await proofFor(directory, { sha, run, attempt });
    const needed = await runtimeNeedsPublication(directory);
    await writeFile(file, JSON.stringify(proof), { flag: "wx" });
    await writeFile(GITHUB_OUTPUT, `needed=${needed}\nmanifest=${proof.publication.manifestSha256}\n`, { flag: "a" });
    console.log(needed ? "New runtime" : "Verified existing publication", proof.publication.manifestSha256);
  } else {
    assert.equal(mode, "check");
    await validateProof(directory, { sha, run: CI_RUN_ID, attempt: CI_ATTEMPT },
      JSON.parse(await readFile(file, "utf8")));
  }
}

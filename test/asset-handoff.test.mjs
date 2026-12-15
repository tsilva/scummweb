import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { makeHandoff, unchanged } from "../.github/staging/asset-handoff.mjs";
import { sha256Of } from "../scripts/public-release-publication.mjs";

test("incremental transfer preserves the complete manifest and checks even omitted bytes", async t => {
  const dir = await mkdtemp(join(tmpdir(), "scummweb-handoff-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, "stage");
  const hint = join(dir, "hint");
  await mkdir(join(root, "site-assets"), { recursive: true });
  const objects = ["one", "two"].map(text => ({ key: "site-assets/" + text, size: 3, url: text,
    sha256: sha256Of(text), contentType: "text/plain", cacheControl: "immutable" }));
  const data = JSON.stringify({ objects });
  await writeFile(join(root, "publication.json"), data);
  for (const file of objects) await writeFile(join(root, file.key), file.url);
  for (const kind of ["missing", "malformed"]) {
    if (kind === "malformed") await writeFile(hint, "{");
    const fallback = join(dir, kind);
    assert.deepEqual(await makeHandoff(root, fallback, hint, true), { files: 2, omitted: 0, bytes: 6 });
    assert.equal(await readFile(join(fallback, "publication.json"), "utf8"), data);
  }
  await writeFile(hint, JSON.stringify({ objects: [{ ...objects[0], url: "prior" },
    { ...objects[1], sha256: sha256Of("old") }] }));
  const out = join(dir, "out");
  assert.deepEqual(await makeHandoff(root, out, hint, true), { files: 1, omitted: 1, bytes: 3 });
  assert.equal(await readFile(join(out, "publication.json"), "utf8"), data);
  assert.deepEqual(await readdir(join(out, "site-assets")), ["two"]);
  assert.equal((await makeHandoff(root, join(dir, "manual"), hint, false)).files, 2);
  await writeFile(join(root, objects[0].key), "bad");
  await assert.rejects(makeHandoff(root, join(dir, "bad"), hint, true), /bytes changed/);
});

test("changes to key, content, length or storage metadata always send the file", () => {
  const file = { key: "name", size: 1, sha256: "hash", contentType: "type", cacheControl: "policy" };
  for (const field of Object.keys(file)) {
    assert.equal(unchanged([file], [{ ...file, [field]: "changed" }]).size, 0);
  }
  assert.equal(unchanged([file], []).size, 0);
});

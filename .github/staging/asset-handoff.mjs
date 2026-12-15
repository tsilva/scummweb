import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFile, link, lstat, mkdir, readFile, realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

// A previous manifest is an optimization hint. The isolated publisher verifies
// every omitted object in R2 before accepting the handoff or writing anything.
export function unchanged(current, previous) {
  const prior = new Map(previous.map(file => [file.key, file]));
  return new Set(current.filter(file => {
    const old = prior.get(file.key);
    return old && old.sha256 === file.sha256 && old.size === file.size &&
      old.contentType === file.contentType && old.cacheControl === file.cacheControl;
  }).map(file => file.key));
}

export async function makeHandoff(root, output, hint, incremental) {
  const manifest = join(root, "publication.json");
  const { objects } = JSON.parse(await readFile(manifest, "utf8"));
  assert.ok(Array.isArray(objects) && objects.length >= 2 && objects.length <= 1024);
  let omit = new Set();
  if (incremental) {
    try {
      const stat = await lstat(hint);
      if (stat.isFile() && stat.size <= 1024 * 1024) {
        const previous = JSON.parse(await readFile(hint, "utf8"));
        omit = unchanged(objects, previous.objects);
      }
    } catch {
      console.log("Previous asset index unavailable. Sending the complete artifact.");
    }
  }
  await mkdir(output);
  const realRoot = await realpath(root);
  let bytes = 0;
  const queue = objects.values();
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (const file of queue) {
      const path = resolve(realRoot, file.key);
      assert.ok(path.startsWith(realRoot + "/site-assets/") && path === realRoot + "/" + file.key &&
        await realpath(path) === path, "Invalid asset path");
      const stat = await lstat(path);
      assert.ok(stat.isFile() && stat.size === file.size && stat.size <= 16 * 1024 * 1024, "Invalid handoff file");
      const hash = createHash("sha256").update(await readFile(path)).digest("hex");
      assert.equal(hash, file.sha256, "Staged bytes changed");
      if (!omit.has(file.key)) {
        const dest = join(output, file.key);
        await mkdir(dirname(dest), { recursive: true });
        await link(path, dest);
        bytes += stat.size;
      }
    }
  }));
  await copyFile(manifest, join(output, "publication.json"));
  return { files: objects.length - omit.size, omitted: omit.size, bytes };
}

if (import.meta.main) {
  const [root, output, hint] = process.argv.slice(2);
  const result = await makeHandoff(root, output, hint, process.env.INCREMENTAL === "true");
  console.log("Public asset handoff", JSON.stringify(result));
}

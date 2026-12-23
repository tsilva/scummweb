import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BlobWriter, Uint8ArrayReader, ZipWriter } from "@zip.js/zip.js";
import { scummbenchSelection } from "../app/scummbench-library.mjs";
import { fileNode, prepareLocalArchive } from "../app/local-game-import.mjs";
import { indexLibrary, listLibrary, openLibraryGame } from "../agent-backbone/src/headless-library.js";
import { gameIso } from "./helpers/game-iso.mjs";

async function folder(t) {
  const root = await mkdtemp(join(tmpdir(), "scummweb-library-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "sub"));
  return root;
}

async function archive(byte) {
  const writer = new ZipWriter(new BlobWriter());
  await writer.add("wrapper/story.dat", new Uint8ArrayReader(Uint8Array.of(byte)));
  return new Uint8Array(await (await writer.close()).arrayBuffer());
}

test("browser export selects a moved ZIP without exporting file names, URLs, IDs or saves", async t => {
  const root = await folder(t);
  const bytes = await archive(42);
  const source = await prepareLocalArchive(fileNode(new File([bytes], "private.zip")));
  const selection = scummbenchSelection([{ versions: [
    { source }, { source }, {}, { source: { ...source, url: "https://example.org", fingerprint: "a".repeat(64) } }
  ] }]);
  assert.deepEqual(selection, { format: "scummweb-selection-v1", fingerprints: [source.fingerprint] });
  const manifest = join(root, "selection.json");
  await writeFile(manifest, JSON.stringify(selection));
  const game = join(root, "sub", "The Secret of Monkey Island (CD DOS VGA).zip");
  await writeFile(game, bytes);
  await writeFile(join(root, "The Secret of Monkey Island (Demo).zip"), await archive(19));
  await writeFile(join(root, "bad.zip"), "invalid");
  assert.deepEqual(await indexLibrary(root, manifest), { missing: 0, unreadable: 1 });
  const target = "local-" + source.fingerprint;
  assert.deepEqual(await listLibrary(root), [{ target, slug: "the-secret-of-monkey-island" }]);
  assert.deepEqual(await openLibraryGame(root, target), { engine: "scumm", files: [["/local-game/story.dat", Uint8Array.of(42)]] });
  await indexLibrary(root);
  assert.deepEqual((await listLibrary(root)).map(g => g.slug).sort(), ["the-secret-of-monkey-island", "the-secret-of-monkey-island-demo"]);
  await writeFile(game, await archive(43));
  await assert.rejects(openLibraryGame(root, target), /changed/);
  assert.deepEqual(await indexLibrary(root, manifest), { missing: 1, unreadable: 1 });
  assert.deepEqual(await listLibrary(root), []);
});

test("ISO data stays under the virtual game root and a modified index cannot select arbitrary files", async t => {
  const root = await folder(t);
  await writeFile(join(root, "story.iso"), gameIso());
  await symlink(join(root, "story.iso"), join(root, "linked.iso"));
  await indexLibrary(root);
  const [{ target }] = await listLibrary(root);
  const { files } = await openLibraryGame(root, target);
  assert.equal(files[0][0], "/local-game/VOL.CAT");
  assert.equal(new TextDecoder().decode(files[0][1]), "123456789");
  const file = join(root, ".scummbench-library.json");
  const data = JSON.parse(await readFile(file));
  for (const name of ["../story.iso", "linked.iso", "/story.iso", "sub/../story.iso"]) {
    data.entries[0].name = name;
    await writeFile(file, JSON.stringify(data));
    await assert.rejects(openLibraryGame(root, target));
    assert.deepEqual(await listLibrary(root), []);
  }
  await writeFile(file, "{}");
  await assert.rejects(indexLibrary(root), /Invalid library index/);
});

test("linked selection tracks additions, replacement, last removal and undo without a CLI import", async t => {
  const { savedLibrary, selectionFile, writeSelection } = await import("../app/scummbench-library.mjs");
  const { getPresentedCatalog } = await import("../app/game-page-data.js");
  const root = await folder(t);
  const bytes = await archive(77);
  const name = "The Secret of Monkey Island (CD DOS VGA).zip";
  const game = await prepareLocalArchive(fileNode(new File([bytes], name)));
  const source = { ...game, id: "private-profile" };
  await writeFile(join(root, "sub", name), bytes);
  await writeFile(join(root, "not-selected.iso"), gameIso());
  const path = join(root, selectionFile);
  await writeFile(path, "");
  const handle = {
    name: selectionFile, getFile: async () => new Blob([await readFile(path)]),
    createWritable: async () => ({ write: text => writeFile(path, text), close() {} }),
  };
  const catalog = getPresentedCatalog();
  const added = await savedLibrary(catalog, async () => [source]);
  const removed = await savedLibrary(catalog, async () => []);
  assert.ok(added.ids.includes("the-secret-of-monkey-island"));
  assert.ok(!removed.ids.includes("the-secret-of-monkey-island"));
  assert.ok(removed.ids.includes("the-secret-of-monkey-island-demo"));
  assert.doesNotMatch(JSON.stringify(added), /private-profile|\.zip|\.iso/);
  await writeSelection(handle, added.selection, true);
  const [entry] = await listLibrary(root);
  assert.equal(entry.slug, "the-secret-of-monkey-island");
  assert.equal((await listLibrary(root)).length, 1);
  await writeSelection(handle, removed.selection);
  assert.deepEqual(await listLibrary(root), []);
  await assert.rejects(openLibraryGame(root, entry.target), /Unknown local edition/);
  await writeSelection(handle, added.selection);
  assert.deepEqual(await listLibrary(root), [entry]);
  // A second archive outside this folder must not block launch. It becomes
  // available on the next lookup once the file arrives.
  const second = await archive(75);
  const later = await prepareLocalArchive(fileNode(new File([second], "later.zip")));
  await writeSelection(handle, { ...added.selection, fingerprints: [source.fingerprint, later.fingerprint] });
  assert.deepEqual(await listLibrary(root), [entry]);
  assert.equal((await openLibraryGame(root, entry.target)).engine, "scumm");
  await writeFile(join(root, "later.zip"), second);
  assert.equal((await listLibrary(root)).length, 2);
  await writeSelection(handle, added.selection);
  await assert.rejects(openLibraryGame(root, "local-" + later.fingerprint), /Unknown local edition/);
  await writeFile(join(root, "sub", name), await archive(78));
  assert.deepEqual(await listLibrary(root), []);
  await writeFile(path, '{"unrelated":true}');
  await assert.rejects(writeSelection(handle, removed.selection), /Unexpected file/);
  assert.equal(await readFile(path, "utf8"), '{"unrelated":true}');
  await assert.rejects(listLibrary(root), /Invalid selection/);
});

test("static bridge sends only the opted-in catalog to the exact ScummBench parent and clears on disconnect", async () => {
  const { GET } = await import("../app/scummbench-library/route.js");
  const { runInNewContext } = await import("node:vm");
  const { createHash } = await import("node:crypto");
  const { catalogKey } = await import("../app/scummbench-library.mjs");
  const response = GET();
  const code = (await response.text()).match(/<script>([\s\S]+)<\/script>/)[1];
  const policy = response.headers.get("content-security-policy");
  assert.ok(policy.includes("frame-ancestors https://scummbench.tsilva.eu"));
  assert.ok(policy.includes("sha256-" + createHash("sha256").update(code).digest("base64")));
  let value = null;
  const messages = [], events = {};
  runInNewContext(code, {
    parent: { postMessage(data, origin) {
      assert.equal(origin, "https://scummbench.tsilva.eu");
      messages.push(JSON.parse(JSON.stringify(data)));
    } },
    window: {}, addEventListener(name, handler) { events[name] = handler; },
    document: { addEventListener() {} },
    localStorage: { getItem(key) { assert.equal(key, catalogKey); return value; } },
  });
  assert.equal(messages.at(-1).ids, null);
  value = JSON.stringify(["test-game", "secret.zip", { name: "private" }]);
  events.storage({ key: catalogKey });
  assert.deepEqual(messages.at(-1), { type: "scummweb:library-v1", ids: ["test-game"] });
  value = null;
  events.storage({ key: catalogKey });
  assert.equal(messages.at(-1).ids, null);
});

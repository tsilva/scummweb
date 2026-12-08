import assert from "node:assert/strict";
import test from "node:test";
import { BlobReader, BlobWriter, TextReader, Uint8ArrayWriter, ZipReader, ZipWriter } from "@zip.js/zip.js";
import { exportScummvmSaves, readSaveImport, streamScummvmSaves } from "../app/save-backups/scummvm-transfer.mjs";
import { getSaveDestinations, identifySet, exportBackup } from "../app/save-backups/backups.mjs";

const bytes = (text) => new TextEncoder().encode(text);
const destinations = await getSaveDestinations([{ target: "sky", displayTitle: "Beneath a Steel Sky" },
  { target: "queen", displayTitle: "Flight of the Amazon Queen" }], []);
const sky = { ...destinations[0], isolated: true }, queen = { ...destinations[1], isolated: true };
async function set(destination, contents) {
  const set = { destination, files: Object.entries(contents).map(([path, text]) => ({ path, data: bytes(text), modifiedAt: 1700000000000 })) };
  return { ...set, hash: await identifySet(set) };
}
const file = (name, text) => new File([text], name, { lastModified: 1700000000000 });
async function zip(contents) {
  const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false, level: 0 });
  for (const [name, text] of Object.entries(contents)) await writer.add(name, new TextReader(text));
  return writer.close();
}

test("desktop exports contain native filenames and byte-exact files without a manifest", async () => {
  const original = await set(sky, { "SKY-VM.001": "native slot", "SKY-VM.SAV": "native descriptions" });
  const reader = new ZipReader(new BlobReader(await exportScummvmSaves([original])), { useWebWorkers: false });
  try {
    const entries = await reader.getEntries();
    assert.equal(entries.length, 2);
    for (const originalFile of original.files) {
      const entry = entries.find(({ filename }) => filename.endsWith(`/current/${originalFile.path}`));
      assert.ok(entry);
      assert.deepEqual(await entry.getData(new Uint8ArrayWriter()), originalFile.data);
    }
    assert.ok(entries.every(({ filename }) => !filename.includes("manifest.json")));
  } finally { await reader.close(); }
});

test("the streamed ZIP writes each copy before requesting the next and can be re-imported", async () => {
  const active = await set(sky, { "SKY-VM.001": "native slot", "SKY-VM.SAV": "native descriptions" });
  const older = await set(sky, { "SKY-VM.001": "earlier slot", "SKY-VM.SAV": "earlier descriptions" });
  const output = [];
  const progress = [];
  let closed = false;
  await streamScummvmSaves({ createWritable: async () => ({
    async write(chunk) { output.push(chunk.slice()); },
    async close() { closed = true; },
    async abort() { assert.fail("A valid ZIP should be committed"); },
  }) }, async add => {
    await add(active);
    assert.ok(output.some(chunk => chunk.length > 0));
    assert.equal(closed, false);
    assert.deepEqual(progress[0], { stage: "write", title: sky.title, percentage: 0 });
    assert.ok(progress.some(({ percentage }) => percentage > 0 && percentage < 100));
    assert.equal(progress.at(-1).percentage, 100);
    assert.equal(await add({ ...active, id: "duplicate" }), false);
    await add({ ...older, id: older.hash });
  }, { includeDesktopCheckpoints: false, onProgress: activity => progress.push(activity) });
  assert.equal(closed, true);
  const imported = await readSaveImport([new Blob(output)], destinations);
  assert.deepEqual(imported.map(({ files, recovery }) => ({ files, recovery })), [
    { files: active.files, recovery: undefined }, { files: older.files, recovery: true },
  ]);
});

test("a streamed ZIP can exceed 512 MiB with a bounded writer and no library-sized Blob", async () => {
  const payload = new Uint8Array(32 * 1024 * 1024);
  let bytes = 0, largestWrite = 0;
  await streamScummvmSaves({ createWritable: async () => ({
    async write(chunk) { bytes += chunk.length; largestWrite = Math.max(largestWrite, chunk.length); },
    async close() {},
    async abort() { assert.fail("The streamed export must not have a 512 MiB limit"); },
  }) }, async add => {
    for (let index = 0; index < 17; index++) {
      await add({ destination: queen, id: "recovery", hash: index.toString(16).padStart(64, "0"),
        files: [{ path: "queen.s01", data: payload }] });
      assert.ok(bytes >= (index + 1) * payload.length);
    }
  });
  assert.ok(bytes > 512 * 1024 * 1024);
  assert.ok(largestWrite <= payload.length);
});

test("cancellation, cloud failure, and a full destination abort the file without committing it", async () => {
  const active = await set(queen, { "queen.s01": "native slot" });
  for (const cause of ["cancel", "cloud", "disk"]) {
    const controller = new AbortController();
    const diskError = new DOMException("The selected drive is full", "QuotaExceededError");
    let aborted = false;
    await assert.rejects(streamScummvmSaves({ createWritable: async () => ({
      async write() { if (cause === "disk") throw diskError; },
      async close() { assert.fail("An incomplete export must never commit the file"); },
      async abort() { aborted = true; },
    }) }, async add => {
      await add(active);
      if (cause === "cloud") throw new Error("Cloud read failed");
      if (cause === "cancel") controller.abort();
    }, { signal: controller.signal }), cause === "cancel" ? { name: "AbortError" }
      : cause === "disk" ? { name: "QuotaExceededError" } : /Cloud read failed/);
    assert.equal(aborted, true);
  }
});

test("ordinary raw saves and a standard desktop ZIP import with companions into isolated editions", async () => {
  const originals = [file("SKY-VM.001", "slot"), file("SKY-VM.SAV", "index"), file("queen.s01", "queen")];
  for (const inputs of [originals, [await zip({ "desktop/SKY-VM.001": "slot", "desktop/SKY-VM.SAV": "index", "desktop/queen.s01": "queen" })]]) {
    const sets = await readSaveImport(inputs, destinations);
    assert.equal(sets.length, 2);
    assert.ok(sets.every(({ destination }) => destination.isolated));
    assert.deepEqual(sets.find(({ destination }) => destination.family === "sky").files.map(({ path }) => path).sort(), ["SKY-VM.001", "SKY-VM.SAV"]);
  }
});

test("active and recovery copies of the same filename remain separate through a native ZIP round trip", async () => {
  const active = await set(sky, { "SKY-VM.001": "current", "SKY-VM.SAV": "index" });
  const older = await set(sky, { "SKY-VM.001": "older", "SKY-VM.SAV": "old index" });
  const sets = await readSaveImport([await exportScummvmSaves([active, { ...active, id: "duplicate" }, { ...older, id: "recovery" }])], destinations);
  assert.equal(sets.length, 2);
  assert.equal(sets[0].hash, active.hash); assert.equal(sets[0].recovery, undefined);
  assert.equal(sets[1].hash, older.hash); assert.equal(sets[1].recovery, true);
});

test("different imported editions round trip without filename collisions or browser source identities", async () => {
  const sources = ["a", "b"].map((value) => ({ id: value, name: "Same Game.zip", fingerprint: value.repeat(64) }));
  const sourceDestinations = await getSaveDestinations([], sources);
  const originals = await Promise.all(sourceDestinations.filter(({ fingerprint }) => fingerprint).map((destination, index) => set(destination, { "game.001": `edition ${index}` })));
  const blob = await exportScummvmSaves(originals);
  const otherBrowser = await getSaveDestinations([], sources.map((source) => ({ ...source, id: source.id + "-other-browser" })));
  const imported = await readSaveImport([blob], otherBrowser);
  assert.equal(imported.length, 2);
  assert.deepEqual(imported.map(({ hash }) => hash).sort(), originals.map(({ hash }) => hash).sort());
  assert.ok(imported.every(({ destination }) => otherBrowser.some(({ key }) => key === destination.key)));
  const missing = await readSaveImport([blob], []);
  assert.deepEqual(missing.map(({ destination }) => destination.fingerprint).sort(), sources.map(({ fingerprint }) => fingerprint).sort());
});

test("unrecognized ordinary filenames require one explicit matching game, never a guessed destination", async () => {
  const inputs = [file("custom.001", "progress")];
  await assert.rejects(readSaveImport(inputs, destinations), { kind: "choose-game" });
  const [imported] = await readSaveImport(inputs, destinations, queen.key);
  assert.equal(imported.destination.key, queen.key);
  assert.equal(imported.destination.isolated, true);
  assert.equal(imported.files[0].path, "custom.001");
});

test("missing Sky companions, empty saves, duplicate case and traversal are rejected", async () => {
  await assert.rejects(readSaveImport([file("SKY-VM.001", "slot")], destinations), /SKY-VM.SAV/);
  await assert.rejects(readSaveImport([file("queen.s01", "")], destinations), /nonempty/);
  await assert.rejects(readSaveImport([file("queen.s01", "one"), file("QUEEN.S01", "two")], destinations), /duplicate/);
  await assert.rejects(readSaveImport([file("../queen.s01", "bad")], destinations), /filename/);
  await assert.rejects(readSaveImport([await zip({ "../queen.s01": "bad" })], destinations), /unsupported|Unsafe filename/);
  await assert.rejects(readSaveImport([await zip({ "queen.s01": "one", "QUEEN.S01": "two" })], destinations), /duplicate/);
});

test("archive expansion and input collection limits are enforced before importing", async () => {
  await assert.rejects(readSaveImport(Array.from({ length: 4097 }, () => file("queen.s01", "data")), destinations), /4,096 files/);
  const compressed = new ZipWriter(new BlobWriter(), { useWebWorkers: false, level: 6 });
  await compressed.add("queen.s01", new TextReader("x".repeat(64 * 1024 * 1024 + 1)));
  await assert.rejects(readSaveImport([await compressed.close()], destinations), /exceeds 64 MiB/);
});

test("cloud archives can still be deliberately imported for recovery", async () => {
  const original = await set(queen, { "queen.s01": "progress" });
  assert.equal((await readSaveImport([await exportBackup([original])], destinations))[0].hash, original.hash);
});

test("the desktop import accepts directory entries only in the native ZIP format", async () => {
  async function withDirectory(name, text) {
    const writer = new ZipWriter(new BlobWriter(), { useWebWorkers: false, level: 0 });
    await writer.add("desktop/", undefined, { directory: true });
    await writer.add(name, new TextReader(text));
    return writer.close();
  }

  const [native] = await readSaveImport([await withDirectory("desktop/queen.s01", "progress")], destinations);
  assert.equal(native.files[0].path, "queen.s01");
  await assert.rejects(readSaveImport([await withDirectory("manifest.json", "{}")], destinations),
    { message: "This backup contains unsupported or duplicate entries." });
});


test("duplicate installations of one edition export as current and recovery without filename collisions", async () => {
  const sourceDestinations = await getSaveDestinations([], ["one", "two"].map((id) => ({ id, name: "Same Game.zip", fingerprint: "c".repeat(64) })));
  const sets = await Promise.all(sourceDestinations.filter(({ fingerprint }) => fingerprint).map((destination, index) => set(destination, { "game.001": `copy ${index}` })));
  const imported = await readSaveImport([await exportScummvmSaves(sets)], []);
  assert.equal(imported.length, 2);
  assert.equal(imported[0].recovery, undefined);
  assert.equal(imported[1].recovery, true);
  assert.deepEqual(imported.map(({ hash }) => hash).sort(), sets.map(({ hash }) => hash).sort());
});

test("a library above 64 MiB round trips through Export all and Import saves", async () => {
  const originals = [];
  for (const [destination, path, byte] of [[sky, "SKY-VM.SAV", 0x31], [queen, "queen.s01", 0x62]]) {
    const set = { destination, files: [{ path, data: new Uint8Array(33 * 1024 * 1024).fill(byte), modifiedAt: 1700000000000 }] };
    originals.push({ ...set, hash: await identifySet(set) });
  }
  const archive = await exportScummvmSaves(originals);
  assert.ok(archive.size > 64 * 1024 * 1024);
  const restored = await readSaveImport([archive], destinations);
  assert.deepEqual(restored.map(set => [set.destination.key, set.hash]), originals.map(set => [set.destination.key, set.hash]));
  const editions = await Promise.all(originals.map(set => exportBackup([set], {
    cloud: { format: "scummweb-edition", version: 1, role: "current" },
  })));
  assert.ok(editions.every(zip => zip.size < 64 * 1024 * 1024));
  assert.deepEqual((await readSaveImport(editions, destinations)).map(set => set.hash), originals.map(set => set.hash));
});

test("an exported recovery copy preserves an empty file without accepting empty loose saves", async () => {
  const recovery = await set(queen, { "queen.s01": "progress", "extra": "" });
  const [restored] = await readSaveImport([await exportScummvmSaves([{ ...recovery, id: recovery.hash }])], destinations);
  assert.equal(restored.hash, recovery.hash);
  assert.equal(restored.recovery, true);
});

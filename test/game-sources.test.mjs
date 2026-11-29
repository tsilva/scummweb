import assert from "node:assert/strict";
import test from "node:test";
import { bucketGames, checkGameSource, localGame, readGameSources, remoteGame, requestGameSourceAccess } from "../app/game-sources.mjs";

test("availability checks read file metadata only with existing permission", async () => {
  const file = new File(["test"], "adventure.zip");
  let permission = "prompt";
  let missing = false;
  let reads = 0;
  const handle = {
    async queryPermission(options) {
      assert.deepEqual(options, { mode: "read" });
      return permission;
    },
    async getFile() {
      reads++;
      if (missing) throw new DOMException("File moved", "NotFoundError");
      return file;
    },
  };
  const source = localGame(handle, file, "game");
  assert.deepEqual(source, { id: "game", name: file.name, handle });
  assert.equal(await checkGameSource(source), "permission");
  assert.equal(reads, 0);

  permission = "granted";
  assert.equal(await checkGameSource(source), "available");
  missing = true;
  assert.equal(await checkGameSource(source), "missing");
  missing = false;
  assert.equal(await checkGameSource(source), "available", "the same saved handle recovers when the path returns");

  const unlinked = localGame(null, file, "game");
  assert.deepEqual(unlinked, { id: "game", name: file.name });
  assert.equal(await checkGameSource(unlinked), "locate");
});

test("launch reuses a recent verified File and refreshes it after expiry", async (t) => {
  let now = 100;
  t.mock.method(performance, "now", () => now);
  const original = new File(["original"], "game.zip");
  const replacement = new File(["replacement"], "game.zip");
  let reads = 0;
  let permission = "granted";
  const handle = {
    queryPermission: async () => permission,
    getFile: async () => ++reads === 1 ? original : replacement,
  };
  const source = localGame(handle, original);
  const files = [];
  const launch = { sharedRead: { reuseVerified: true }, onFile: (file) => files.push(file) };
  assert.equal(await checkGameSource(source, { sharedRead: {} }), "available");
  assert.equal(await checkGameSource(source, launch), "available");
  assert.equal(reads, 1);
  now += 30_001;
  assert.equal(await checkGameSource(source, launch), "available");
  assert.deepEqual(files, [original, replacement]);
  assert.equal(reads, 2);
  permission = "prompt";
  assert.equal(await checkGameSource(source, { sharedRead: { refresh: true } }), "permission");
  assert.equal(await checkGameSource(source, launch), "permission", "a known permission change clears the last verified File");
});

test("a foreground launch and the library share one pending native file open", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const file = new File(["data"], "game.zip");
  const pending = Promise.withResolvers();
  let reads = 0;
  const handle = {
    queryPermission: async () => "granted",
    getFile: () => { reads++; return pending.promise; },
  };
  const source = localGame(handle, file);
  const late = Promise.withResolvers();
  const background = checkGameSource(source, {
    sharedRead: {}, onLateResult: (status, openedFile) => late.resolve({ status, openedFile }),
  });
  await Promise.resolve();
  t.mock.timers.tick(12_000);
  assert.equal(await background, "delayed");

  const controller = new AbortController();
  const cancelled = checkGameSource(source, { sharedRead: { reuseVerified: true }, signal: controller.signal,
    onFile: () => assert.fail("A cancelled launch cannot receive the file") });
  const available = Promise.withResolvers();
  const launch = checkGameSource(source, { sharedRead: { reuseVerified: true }, onFile: available.resolve });
  controller.abort();
  assert.equal(await cancelled, undefined);
  assert.equal(reads, 1);
  pending.resolve(file);
  assert.equal(await launch, "available");
  assert.equal(await available.promise, file);
  assert.deepEqual(await late.promise, { status: "available", openedFile: file });
});

test("retrying after exiting a delayed launch starts a fresh file open", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const staleFile = new File(["old"], "game.zip");
  const currentFile = new File(["new"], "game.zip");
  const firstRead = Promise.withResolvers();
  let reads = 0;
  const source = localGame({
    queryPermission: async () => "granted",
    getFile: () => ++reads === 1 ? firstRead.promise : Promise.resolve(currentFile),
  }, staleFile);
  const controller = new AbortController();
  const delayed = Promise.withResolvers();
  const launch = { sharedRead: { reuseVerified: true } };
  const first = checkGameSource(source, { ...launch, signal: controller.signal, onDelay: delayed.resolve });
  await Promise.resolve();
  t.mock.timers.tick(12_000);
  await delayed.promise;
  controller.abort();
  assert.equal(await first, undefined);

  assert.equal(await checkGameSource(source, { ...launch, onFile: (file) => assert.equal(file, currentFile) }), "available");
  firstRead.resolve(staleFile);
  await firstRead.promise;
  assert.equal(await checkGameSource(source, { ...launch, onFile: (file) => assert.equal(file, currentFile) }), "available");
  assert.equal(reads, 2);
});

test("one launch retry accepts either file open and ignores the losing result", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const winner of [0, 1]) {
    const reads = [Promise.withResolvers(), Promise.withResolvers()];
    const files = [new File(["first"], "game.zip"), new File(["second"], "game.zip")];
    let count = 0;
    const source = localGame({
      queryPermission: async () => "granted",
      getFile: () => reads[count++].promise,
    }, files[0]);
    const delayed = Promise.withResolvers();
    const launch = { sharedRead: { reuseVerified: true } };
    let file;
    const checking = checkGameSource(source, { ...launch, onDelay: delayed.resolve, onFile: (result) => { file = result; } });
    await Promise.resolve();
    t.mock.timers.tick(12_000);
    await delayed.promise;
    assert.equal(count, 1);
    t.mock.timers.tick(3000);
    await new Promise(setImmediate);
    assert.equal(count, 2);

    reads[winner].resolve(files[winner]);
    assert.equal(await checking, "available");
    assert.equal(file, files[winner]);
    reads[1 - winner].reject(new DOMException("Superseded read", "NotFoundError"));
    await new Promise(setImmediate);
    assert.equal(await checkGameSource(source, { ...launch, onFile: (result) => assert.equal(result, file) }), "available");
    assert.equal(count, 2);
  }
});

test("a launch stops waiting after a second unresponsive file open", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const file = new File(["available again"], "game.zip");
  let reads = 0;
  const source = localGame({
    queryPermission: async () => "granted",
    getFile: () => ++reads <= 2 ? new Promise(() => {}) : Promise.resolve(file),
  }, file);
  const delayed = Promise.withResolvers();
  const launch = { sharedRead: { reuseVerified: true } };
  const checking = checkGameSource(source, {
    ...launch, onDelay: delayed.resolve, onFile: () => assert.fail("The file did not respond"),
  });
  await Promise.resolve();
  t.mock.timers.tick(12_000);
  await delayed.promise;
  t.mock.timers.tick(3000);
  await new Promise(setImmediate);
  t.mock.timers.tick(12_000);
  assert.equal(await checking, "delayed");
  assert.equal(reads, 2);
  assert.equal(await checkGameSource(source, { ...launch, onFile: (result) => assert.equal(result,file) }), "available");
  assert.equal(reads, 3);
});

test("slow Continue logs pending permission and file calls without exposing archive data", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const warnings = t.mock.method(console, "warn", () => {});
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const pending = new Promise(() => {});
  let permissions = 0;
  const source = localGame({
    name: "Private archive.zip",
    queryPermission: () => ++permissions === 1 ? pending : Promise.resolve("granted"),
    getFile: () => pending,
  }, new File(["data"], "Private archive.zip"));
  const background = checkGameSource(source, { sharedRead: {} });
  const delayed = Promise.withResolvers();
  const launch = checkGameSource(source, {
    sharedRead: { reuseVerified: true }, onDelay: delayed.resolve, traceContinue: true,
  });
  now = 12_000;
  t.mock.timers.tick(12_000);
  await delayed.promise;
  assert.equal(await background, "delayed");
  assert.equal(warnings.mock.callCount(), 1);
  assert.equal(permissions, 1);
  now = 15_000;
  t.mock.timers.tick(3000);
  await new Promise(setImmediate);
  now = 27_000;
  t.mock.timers.tick(12_000);
  assert.equal(await launch, "delayed");
  assert.equal(permissions, 2);
  const prefix = "[scummweb:file-check] Continue ";
  const diagnostics = warnings.mock.calls.map(({ arguments: [message] }) => {
    assert.ok(message.startsWith(prefix));
    return JSON.parse(message.slice(prefix.length));
  });
  assert.deepEqual(diagnostics, [
    { event: "slow", status: "delayed", elapsedMs: 12_000, initial: "queryPermission", retry: "not-started" },
    { event: "timeout", status: "delayed", elapsedMs: 27_000, initial: "queryPermission", retry: "getFile" },
  ]);
});

test("bucket discoveries and direct links share a URL identity and recheck without downloading", async (t) => {
  const base = "https://games.example.com";
  const [discovered] = bucketGames(base, ["sky"], [{ target: "sky" }]);
  const direct = remoteGame(`${base}/sky.zip`);
  assert.equal(discovered.id, direct.id);
  const head = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, direct.url);
    assert.equal(options.method, "HEAD");
    assert.equal(options.credentials, "omit");
    return new Response(null, { status: 404 });
  });
  assert.equal(await checkGameSource(discovered), "missing");
  assert.equal(head.mock.callCount(), 1);
});

test("legacy folders require a replacement ZIP without touching the directory", async () => {
  for (const source of [
    { id: "old", name: "Game", kind: "folder" },
    { id: "old", name: "Game.zip", handle: { kind: "directory" } },
  ]) {
    if (source.handle) source.handle.queryPermission = () => assert.fail("Do not access old folders");
    assert.equal(await checkGameSource(source), "locate");
  }
});

test("new local sources reject directories and non-ZIP files", () => {
  assert.throws(() => localGame(null, { name: "Game", kind: "folder" }), /Choose a ZIP/);
  assert.throws(() => localGame({ kind: "directory" }, { name: "Game.zip" }), /Choose a ZIP/);
  assert.throws(() => localGame(null, new File(["data"], "Game.7z")), /Choose a ZIP/);
});

test("permission failures and unreadable sources are not falsely marked missing", async () => {
  for (const [name, expected] of [
    ["NotAllowedError", "permission"],
    ["SecurityError", "permission"],
    ["NotFoundError", "missing"],
    ["NotReadableError", "unverified"],
    ["UnknownError", "unverified"],
  ]) {
    const source = localGame({
      queryPermission: async () => "granted",
      getFile: () => { throw new DOMException("Cannot access game", name); },
    }, { name: "game.zip", kind: "zip" });
    assert.equal(await checkGameSource(source), expected, name);
  }
});

test("a stalled permission check stops checking files without opening a late file", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const permission = Promise.withResolvers();
  let reads = 0;
  const source = { name: "game.zip", handle: {
    queryPermission: () => permission.promise,
    getFile: () => { reads++; },
  } };
  const result = checkGameSource(source);
  t.mock.timers.tick(12_000);
  assert.equal(await result, "delayed");
  permission.resolve("granted");
  await new Promise(setImmediate);
  assert.equal(reads, 0, "An expired probe must not start a new file read");
});

test("a stalled file read stops checking and a later probe can reopen the archive", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const blocked = Promise.withResolvers();
  const file = new File(["test"], "game.zip");
  const handle = { queryPermission: async () => "granted", getFile: () => blocked.promise };
  const files = [];
  const options = { onFile: (value) => files.push(value) };
  const source = localGame(handle, file);
  const result = checkGameSource(source, options);
  await Promise.resolve();
  t.mock.timers.tick(12_000);
  assert.equal(await result, "delayed");
  blocked.resolve(file);
  await new Promise(setImmediate);
  assert.deepEqual(files, [], "A late result cannot mark an expired check as available");
  handle.getFile = async () => file;
  assert.equal(await checkGameSource(source, options), "available");
  assert.deepEqual(files, [file]);
});

test("library checks can accept a valid result after the file check deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const file = new File(["test"], "game.zip");
  for (const stage of ["permission", "read"]) {
    const response = Promise.withResolvers();
    const lateResult = Promise.withResolvers();
    const handle = {
      queryPermission: () => stage === "permission" ? response.promise : Promise.resolve("granted"),
      getFile: () => stage === "read" ? response.promise : Promise.resolve(file),
    };
    const source = localGame(handle, file);
    const result = checkGameSource(source, {
      onFile: () => assert.fail("The regular file callback is only for results before the deadline"),
      onLateResult: (status, value) => lateResult.resolve({ status, value }),
    });
    await Promise.resolve();
    t.mock.timers.tick(12_000);
    assert.equal(await result, "delayed");
    response.resolve(stage === "permission" ? "granted" : file);
    assert.deepEqual(await lateResult.promise, { status: "available", value: file });
  }
});

test("stalled library reads time out, abort transactions and close late connections", async (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "indexedDB", previous);
    else delete globalThis.indexedDB;
  });
  let request, closed = 0, aborted = 0;
  Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: { open: () => (request = {}) } });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const lateOpen = assert.rejects(readGameSources([]), { name: "TimeoutError" });
  t.mock.timers.tick(8000);
  await lateOpen;
  request.result = { close() { closed++; }, transaction() { assert.fail("Expired opens must never start a read"); } };
  request.onsuccess();
  assert.equal(closed, 1);

  const pendingRead = assert.rejects(readGameSources([]), { name: "TimeoutError" });
  request.result = { close() { closed++; }, transaction(_store, mode) {
    assert.equal(mode, "readonly");
    return { objectStore: () => ({ getAll: () => ({}) }), abort() { aborted++; this.onabort(); } };
  } };
  request.onsuccess();
  t.mock.timers.tick(8000);
  await pendingRead;
  assert.equal(aborted, 1);
  assert.equal(closed, 2);
});

test("explicit access requests run immediately and validate the ZIP after approval", async () => {
  let requested = false;
  let permission = "prompt";
  let reads = 0;
  const source = localGame({
    requestPermission(options) {
      assert.deepEqual(options, { mode: "read" });
      requested = true;
      permission = "granted";
      return Promise.resolve(permission);
    },
    queryPermission: async () => permission,
    getFile: async () => { reads++; return new File(["test"], "game.zip"); },
  }, { name: "game.zip" });
  const pending = requestGameSourceAccess(source);
  assert.equal(requested, true, "request must preserve the click's user activation");
  assert.equal(await pending, "available");
  assert.equal(reads, 1);
  source.handle.getFile = async () => { throw new DOMException("Moved", "NotFoundError"); };
  assert.equal(await requestGameSourceAccess(source), "missing");
});

test("declined or dismissed permission stays retryable without reading the ZIP", async () => {
  let attempts = 0;
  const source = { handle: {
    requestPermission: async () => { attempts++; return "denied"; },
    getFile: () => assert.fail("Do not read without permission"),
  } };
  assert.equal(await requestGameSourceAccess(source), "permission");
  assert.equal(await requestGameSourceAccess(source), "permission");
  assert.equal(attempts, 2);
  for (const name of ["NotAllowedError", "SecurityError"]) {
    source.handle.requestPermission = async () => { throw new DOMException("Denied", name); };
    assert.equal(await requestGameSourceAccess(source), "permission");
  }
});

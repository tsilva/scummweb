export function memoryStorage() {
  const values = new Map();
  return { values, get length() { return values.size; }, key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)), removeItem: (key) => values.delete(key) };
}

export function browserSaveStorage(files = {}) {
  const storage = memoryStorage();
  const bytes = (text) => new TextEncoder().encode(text);
  const blockKey = () => crypto.randomUUID();
  function inode(tree, key) {
    const directory = !(tree instanceof Uint8Array);
    const dataKey = blockKey();
    const data = directory ? bytes(JSON.stringify(Object.fromEntries(Object.entries(tree).map(([name, child]) => {
      const childKey = blockKey();
      inode(child, childKey);
      return [name, childKey];
    })))) : tree;
    const header = Buffer.alloc(30);
    header.writeUInt32LE(directory ? 4096 : data.length, 0);
    header.writeUInt16LE(directory ? 0x41ff : 0x81ff, 4);
    header.writeDoubleLE(100, 14);
    storage.setItem(key, Buffer.concat([header, Buffer.from(dataKey)]).toString("base64"));
    storage.setItem(dataKey, Buffer.from(data).toString("base64"));
  }
  inode({ "scummvm.ini": bytes("[scummvm]\n"), ".local": { share: { scummvm: { saves: files } } } }, "/");
  return storage;
}

// A small asynchronous IndexedDB fixture covering only these stores' operations.
export function indexedDbFixture() {
  const databases = new Map();
  const tails = new Map();
  const durability = [];
  const fixture = { databases, durability, open(name) {
    const request = {};
    queueMicrotask(() => {
      const fresh = !databases.has(name);
      if (fresh) databases.set(name, new Map());
      const tables = databases.get(name);
      request.result = {
        createObjectStore(table) { tables.set(table, new Map()); }, close() {},
        transaction(names, mode, options) {
          durability.push({ name, table: names, mode, durability: options?.durability });
          const writes = [];
          const ready = tails.get(name) ?? Promise.resolve();
          let finish;
          tails.set(name, new Promise((resolve) => { finish = resolve; }));
          let aborted = false;
          const tx = {
            abort() { aborted = true; },
            objectStore(table = names) {
              const records = tables.get(table);
              function put(record, key) {
                writes.push({ table, key, record: structuredClone(record) });
                return { result: key };
              }
              function read(value) {
                const request = {};
                void ready.then(() => {
                  request.result = structuredClone(value());
                  request.onsuccess?.();
                });
                return request;
              }
              return { get: (key) => read(() => records.get(key)),
                getAll: (range) => read(() => [...records.values()].filter(({ id }) =>
                  !range || id >= range.lower && id < range.upper)),
                put: (record) => put(record, record.id ?? record.key),
                add: (record) => put(record, records.size + 1),
                delete: (key) => { writes.push({ table, key }); return {}; } };
            },
          };
          void ready.then(() => setTimeout(() => {
            try {
              tx.error = fixture.fail?.({ name, names, mode, writes });
              if (aborted || tx.error) { tx.onabort?.(); return; }
              for (const { table, key, record } of writes) {
                if (record === undefined) tables.get(table).delete(key);
                else tables.get(table).set(key, record);
              }
              tx.oncomplete?.();
            } finally {
              finish();
            }
          }, 0));
          return tx;
        },
      };
      if (fresh) request.onupgradeneeded?.();
      request.onsuccess?.();
    });
    return request;
  } };
  return fixture;
}


let nextDropboxRevision = 0;

export function fakeNativeStorage() {
  const files = new Map();
  const revisions = new WeakMap();
  const committed = new Map();
  let editionFolderExists = false;
  return { files,
    offline: false, uploads: 0, failAfterUpload: false, onUpload: null,
    close() {}, async list() { if (this.offline) throw new Error("Offline"); return [...files.keys()]; },
    revision(name) {
      const file = files.get(name);
      if (!file) return undefined;
      if (!revisions.has(file)) {
        const revision = String(++nextDropboxRevision).padStart(9, "0");
        revisions.set(file, revision);
        committed.set(revision, { name, blob: file });
      }
      return revisions.get(file);
    },
    downloadRevision(rev) { return committed.get(rev)?.blob; },
    async download(name) { if (this.offline) throw new Error("Offline"); if (!files.has(name)) throw new Error("Missing"); return files.get(name); },
    async upload(name, blob, { revision } = {}) {
      if (this.offline) throw new Error("Offline");
      if (revision !== undefined && this.revision(name) !== revision) throw new Error("Wrong edition revision");
      this.uploads++; files.set(name, blob);
      const rev = this.revision(name);
      this.onUpload?.();
      if (this.failAfterUpload) { this.failAfterUpload = false; throw new Error("Killed after commit"); }
      return rev;
    },
    async editionFetch(url, options, fallback) {
      const operation = /^https:\/\/(?:api|content)\.dropboxapi\.com\/2\/files\/(.+)$/.exec(url)?.[1];
      if (!operation) return fallback(url, options);
      const arg = JSON.parse(options.headers["Dropbox-API-Arg"] ?? options.body);
      if (arg.path === "/play-activity-v1.json") return Response.json({ error: { ".tag": "path", path: { ".tag": "not_found" } } }, { status: 409 });
      const meta = (name, blob, rev = this.revision(name)) => ({ ".tag": "file", name, size: blob.size, rev });
      const old = operation === "download" && arg.path.startsWith("rev:") && committed.get(arg.path.slice(4));
      const name = old?.name ?? arg.path?.split("/").at(-1);
      await this.onRequest?.({ op: operation === "list_folder" ? "list" : operation, name });
      if (this.offline) throw new Error("Offline");
      if (operation === "list_folder" && arg.path === "/saves-v2") {
        if (!editionFolderExists && !files.size) {
          return Response.json({ error: { ".tag": "path", path: { ".tag": "not_found" } } }, { status: 409 });
        }
        return Response.json({ entries: (await this.list()).map(name => meta(name, files.get(name))), has_more: false });
      }
      if (operation === "create_folder_v2" && arg.path === "/saves-v2") {
        editionFolderExists = true;
        return Response.json({ metadata: {} });
      }
      if (operation === "download") {
        const rev = this.revision(name);
        const blob = old && arg.path !== `rev:${rev}` ? old.blob : await this.download(name);
        return new Response(blob, { headers: { "Dropbox-API-Result": JSON.stringify(meta(name, blob, old ? arg.path.slice(4) : rev)) } });
      }
      if (operation === "upload" && arg.path.startsWith("/saves-v2/")) {
        const revision = arg.mode.update;
        if (revision ? this.revision(name) !== revision : files.has(name)) {
          return Response.json({ error: { ".tag": "path", path: { ".tag": "conflict" } } }, { status: 409 });
        }
        const rev = await this.upload(name, options.body, { revision });
        return Response.json(meta(name, options.body, rev));
      }
      throw new Error(`Unexpected Dropbox fixture operation: ${operation}`);
    },
  };
}

// Exercise the real browser/native bridge boundary with synthetic native replies.
export function nativeCloudBrowser(server, storage) {
  const events = new EventTarget();
  const origin = "https://example.test";
  const frames = new Set();
  function dispatch(source, data, eventOrigin = origin) {
    const event = new Event("message");
    Object.assign(event, { origin: eventOrigin, source, data: { type: "scummweb:cloud", ...data } });
    events.dispatchEvent(event);
  }
  const window = { localStorage: storage, dispatchEvent: events.dispatchEvent.bind(events),
    addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events) };
  const document = { hidden: false, addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events), body: { append(frame) {
    frames.add(frame); setTimeout(() => dispatch(frame.contentWindow, { op: "booted" }), 0);
  } }, createElement() {
    let config;
    const frame = { setAttribute() {}, remove() { frames.delete(frame); }, contentWindow: { postMessage(data) {
      setTimeout(async () => {
        try {
          await server.onRequest?.(data, (progress) => dispatch(frame.contentWindow, { id: data.id, ...progress }));
          let result = {};
          if (data.op === "init") config = data.config;
          else if (data.op === "refresh") { if (server.offline) throw new Error("Offline"); config += "\n# renewed\n"; }
          else if (data.op === "list") result = { entries: (await server.list()).map((name) => ({ name, size: server.files.get(name).size, revision: server.revision?.(name) })) };
          else if (data.op === "upload") await server.upload(data.name, new Blob([data.bytes]));
          else if (data.op === "download") result = { bytes: new Uint8Array(await (await server.download(data.name)).arrayBuffer()) };
          dispatch(frame.contentWindow, { id: data.id, ok: true, config, ...result });
        } catch { dispatch(frame.contentWindow, { id: data.id, ok: false, kind: "request", config }); }
      }, 0);
    } } };
    return frame;
  } };
  return { window, document, location: { origin }, frames, dispatch };
}

import { DropboxError, limitedBlob, maxBackupBytes } from "./client.mjs";

const folder = "/saves-v2";
const archiveName = /^[a-f0-9]{64}(?:-[a-f0-9]{64})?\.zip$/;
const revisionPattern = /^[a-f0-9]{9,}$/;
const metadataLimit = 4 * 1024 * 1024;
export const dropboxRetryPrefix = "scummweb.dropbox-retry.v1:";
const retryMessage = "Dropbox is limiting save requests. Sync will retry automatically.";
const fullStorageErrors = new Set(["insufficient_space", "member_folder_insufficient_space", "team_folder_insufficient_space"]);

function checkWriteError(response, { error }) {
  if (response.status !== 409 || error?.[".tag"] !== "path") return;
  const reason = error.reason ?? error.path?.reason ?? error.path;
  const tag = reason?.[".tag"];
  if (fullStorageErrors.has(tag)) {
    throw new DropboxError("Dropbox is full. Your saves are still on this device. Free up space in Dropbox to resume syncing.", "dropbox-full");
  }
  return tag;
}

export function createEditionTransport({ token, accountId, signal, progress = () => {}, expired = () => {}, fetcher = fetch }) {
  let entries = new Map();
  let folderExists = false;
  let retryUntil = 0;
  const retryKey = accountId && dropboxRetryPrefix + accountId;
  function retryDeadline() {
    try { return Math.max(retryUntil, retryKey ? Number(localStorage.getItem(retryKey)) || 0 : 0); }
    catch { return retryUntil; }
  }

  function path(name) {
    if (!archiveName.test(name)) throw new DropboxError("Invalid Dropbox save name.", "integrity");
    return `${folder}/${name}`;
  }

  async function request(operation, args, { content = false, body } = {}) {
    if (Date.now() < retryDeadline()) throw new DropboxError(retryMessage, "rate-limit");
    const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(120_000)].filter(Boolean));
    requestSignal.throwIfAborted();
    const response = await fetcher(`https://${content ? "content" : "api"}.dropboxapi.com/2/files/${operation}`, {
      method: "POST", credentials: "omit", cache: "no-store", redirect: "error", referrerPolicy: "no-referrer",
      signal: requestSignal,
      headers: { Authorization: `Bearer ${token}`,
        ...(content ? { "Dropbox-API-Arg": JSON.stringify(args), ...(body && { "Content-Type": "application/octet-stream" }) }
          : { "Content-Type": "application/json" }) },
      body: content ? body : JSON.stringify(args),
    });
    if (requestSignal.aborted) {
      await response.body?.cancel().catch(() => {});
      requestSignal.throwIfAborted();
    }
    progress();
    if (response.ok || response.status === 409) return response;
    await response.body?.cancel();
    if (response.status === 401) {
      await expired();
      throw new DropboxError("Dropbox needs to renew the save session. Sync will retry.", "expired");
    }
    if (response.status === 429) {
      const after = response.headers.get("Retry-After");
      const now = Date.now();
      const next = after && /^\d+$/.test(after) ? now + 1000 * Number(after) : Date.parse(after);
      retryUntil = Math.max(retryDeadline(), Number.isFinite(next) && next > now ? next : now + 30_000 + Math.random() * 5_000);
      try { if (retryKey) localStorage.setItem(retryKey, String(retryUntil)); } catch { /* This transport still backs off. */ }
      throw new DropboxError(retryMessage, "rate-limit");
    }
    throw new DropboxError("Could not sync Dropbox saves. Your local copies are retained.");
  }

  async function json(response, limit = metadataLimit) {
    try { return JSON.parse(await (await limitedBlob(response, limit)).text()); }
    catch { throw new DropboxError("Dropbox returned invalid save metadata.", "integrity"); }
  }

  function saveEntry(entry) {
    if (!archiveName.test(entry?.name) || !revisionPattern.test(entry.rev ?? "")
      || !Number.isSafeInteger(entry.size) || entry.size <= 0 || entry.size > maxBackupBytes) {
      throw new DropboxError("Dropbox returned invalid save metadata or a save ZIP over 64 MiB.", "integrity");
    }
    return entry;
  }

  async function list() {
    let response = await request("list_folder", { path: folder, limit: 500 });
    let page = await json(response);
    if (response.status === 409 && page.error?.path?.[".tag"] === "not_found") {
      folderExists = false;
      entries.clear();
      return [];
    }
    const next = new Map();
    const cursors = new Set();
    for (;;) {
      if (!response.ok || !Array.isArray(page.entries)) throw new DropboxError("Could not list Dropbox saves.");
      for (const entry of page.entries) {
        if (entry[".tag"] === "file" && archiveName.test(entry.name)) next.set(entry.name, entry);
      }
      if (!page.has_more) break;
      if (typeof page.cursor !== "string" || !page.cursor || cursors.has(page.cursor)) {
        throw new DropboxError("Dropbox returned an incomplete save listing.", "integrity");
      }
      cursors.add(page.cursor);
      response = await request("list_folder/continue", { cursor: page.cursor });
      page = await json(response);
    }
    entries = next;
    folderExists = true;
    return [...entries.keys()];
  }

  async function download(name, { onProgress, onRevision, revision = entries.get(name)?.rev, live = false } = {}) {
    path(name);
    if (entries.has(name)) saveEntry(entries.get(name));
    const response = await request("download", { path: revision && !live ? `rev:${revision}` : path(name) }, { content: true });
    if (!response.ok) {
      await response.body?.cancel();
      throw new DropboxError("Dropbox saves changed during sync. Checking them again shortly.", "changed");
    }
    let entry;
    try {
      entry = saveEntry(JSON.parse(response.headers.get("Dropbox-API-Result")));
      if (entry.name !== name) throw new Error("Wrong save file");
    } catch {
      await response.body?.cancel();
      throw new DropboxError("Dropbox returned an unexpected save revision.", "integrity");
    }
    if (revision && entry.rev !== revision) {
      await response.body?.cancel();
      throw new DropboxError("Dropbox saves changed during sync. Checking them again shortly.", "changed");
    }
    const blob = await limitedBlob(response, entry.size, loaded => {
      progress();
      onProgress?.({ loaded, total: entry.size });
    });
    if (blob.size !== entry.size) throw new DropboxError("Dropbox returned an incomplete save download.", "integrity");
    onRevision?.(entry.rev);
    return blob;
  }

  return {
    list, download,
    revision: name => entries.get(name)?.rev,
    async upload(name, blob, { revision, onProgress } = {}) {
      if (blob.size > maxBackupBytes) throw new DropboxError("This game edition exceeds the 64 MiB Dropbox ZIP limit.", "edition");
      if (!folderExists) {
        const response = await request("create_folder_v2", { path: folder, autorename: false });
        const result = await json(response);
        checkWriteError(response, result);
        if (!response.ok && result.error?.path?.conflict?.[".tag"] !== "folder") {
          throw new DropboxError("Could not create the Dropbox saves folder.");
        }
        folderExists = true;
      }
      const response = await request("upload", { path: path(name),
        mode: revision ? { ".tag": "update", update: revision } : "add",
        autorename: false, strict_conflict: true, mute: true }, { content: true, body: blob });
      const result = await json(response);
      if (checkWriteError(response, result) === "conflict") {
        throw new DropboxError("Dropbox saves changed during sync. Checking them again shortly.", "changed");
      }
      if (!response.ok) throw new DropboxError("Could not upload this Dropbox save. Your local copy is retained.", "edition");
      const entry = saveEntry(result);
      if (entry.name !== name || entry.size !== blob.size) throw new DropboxError("Dropbox returned an unexpected upload result.", "integrity");
      entries.set(name, entry);
      onProgress?.({ loaded: blob.size, total: blob.size });
      return entry.rev;
    },
  };
}

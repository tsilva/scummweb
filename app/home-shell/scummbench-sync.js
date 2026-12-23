"use client";

import { useEffect, useState } from "react";
import { catalogKey, downloadSelection, savedLibrary, scummbenchSelection, selectionFile, selectionHandle, writeSelection } from "../scummbench-library.mjs";

// A fresh read inside the lock prevents an older tab finishing last and
// restoring a removed title. Browsers without locks still serialize this tab.
const linkedKey = "scummweb.scummbench.file.v1";
let pending = Promise.resolve();
function serialize(action) {
  const task = pending.then(() => navigator.locks ? navigator.locks.request(catalogKey, action) : action());
  pending = task.catch(() => {});
  return task;
}

export default function ScummBenchSync({ catalog, items, disabled, editing }) {
  const [connected, setConnected] = useState(false);
  const [linked, setLinked] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [picker, setPicker] = useState(null);
  // Archive checks change status frequently. Only the membership matters.
  const revision = JSON.stringify(items.flatMap(item => item.versions.flatMap(({ source }) =>
    source ? [[source.id, source.fingerprint]] : [])));

  async function sync(action, file) {
    setError("");
    try {
      await serialize(async () => {
        if (action === "disconnect") {
          localStorage.removeItem(catalogKey);
          setConnected(false);
          return;
        }
        const share = action === "connect" || localStorage.getItem(catalogKey) !== null;
        const link = picker && localStorage.getItem(linkedKey) === "1";
        setLinked(link);
        if (action === "unlink") {
          const handle = await selectionHandle();
          if (handle) {
            try {
              await handle.requestPermission({ mode: "readwrite" });
              await writeSelection(handle, scummbenchSelection([]));
            } catch (error) {
              if (error.name !== "NotFoundError") throw error;
            }
          }
          await selectionHandle(null);
          localStorage.removeItem(linkedKey);
          setLinked(false);
          return;
        }
        if (!share && !link && !file) return;
        const { ids, selection } = await savedLibrary(catalog);
        if (share) {
          localStorage.setItem(catalogKey, JSON.stringify(ids));
          setConnected(true);
        }
        if (link || file) {
          try {
            const handle = file ?? await selectionHandle();
            await writeSelection(handle, selection, Boolean(file));
            if (file) {
              await selectionHandle(file);
              localStorage.setItem(linkedKey, "1");
              setLinked(true);
            }
          } catch {
            setError("Local sync paused. Reconnect scummweb-library.json in the game folder.");
          }
        }
      });
    } catch {
      if (action || linked || connected) setError("ScummBench sync failed. Check browser storage and file permissions.");
    }
  }

  useEffect(() => {
    setPicker(typeof window.showSaveFilePicker === "function");
    function changed() {
      try {
        setConnected(localStorage.getItem(catalogKey) !== null);
        setLinked(localStorage.getItem(linkedKey) === "1");
      } catch { /* Storage is optional until the user connects. */ }
    }
    changed();
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, []);

  useEffect(() => {
    if (catalog && picker !== null) void sync();
  }, [catalog, picker, revision]);

  async function choose() {
    setBusy(true);
    try {
      if (linked) {
        const handle = await selectionHandle();
        if (handle) {
          if (await handle.requestPermission({ mode: "readwrite" }) !== "granted") {
            return setError("Allow file access to resume local sync.");
          }
          try {
            await handle.getFile();
            return await sync("link", handle);
          } catch (error) {
            if (error.name !== "NotFoundError") throw error;
          }
        }
      }
      const file = await window.showSaveFilePicker({ suggestedName: selectionFile, id: "scummbench-library",
        types: [{ description: "ScummBench library", accept: { "application/json": [".json"] } }] });
      if (file.name !== selectionFile) return setError("Keep the filename scummweb-library.json.");
      await sync("link", file);
    } catch (error) {
      if (error.name !== "AbortError") setError("Could not connect the local player.");
    } finally { setBusy(false); }
  }

  if (!editing) return error && <p className="library-edit-help" role="status">{error}</p>;
  return <section className="bench-sync" aria-label="ScummBench sync">
    <strong>ScummBench</strong>
    <p>Show included games and recognized imports on scummbench.tsilva.eu in this browser. Only catalog IDs are shared.</p>
    <button className="secondary-button" type="button" disabled={disabled || busy || !catalog}
      onClick={() => sync(connected ? "disconnect" : "connect")}>{connected ? "Disconnect ScummBench" : "Connect ScummBench"}</button>
    {picker && <>
      <p>For local agents, save {selectionFile} beside your ZIPs and ISOs. ScummWEB updates the archive fingerprints automatically.</p>
      <button className="secondary-button" type="button" disabled={disabled || busy || !catalog}
        onClick={choose}>{linked ? "Reconnect local player" : "Connect local player"}</button>
      {linked && <button className="secondary-button" type="button" disabled={disabled || busy}
        onClick={() => sync("unlink")}>Disconnect local player</button>}
    </>}
    {picker === false &&
      <button className="secondary-button" type="button" disabled={disabled}
        onClick={() => downloadSelection(scummbenchSelection(items))}>Download local selection</button>}
    {error && <p role="status">{error}</p>}
  </section>;
}

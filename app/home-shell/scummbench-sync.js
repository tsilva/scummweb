"use client";

import { useEffect, useState } from "react";
import {
  catalogKey, downloadSelection, newPlayerLink, playerLink, savedLibrary, scummbenchSelection,
  selectionFile, selectionHandle, sendSelection, writeSelection,
} from "../scummbench-library.mjs";

// A fresh read inside the lock prevents an older tab finishing last and
// restoring a removed title. Browsers without locks still serialize this tab.
const linkedKey = "scummweb.scummbench.file.v1";
const playerKey = "scummweb.scummbench.player.v1";
let pending = Promise.resolve();
function serialize(action) {
  const task = pending.then(() => navigator.locks ? navigator.locks.request(catalogKey, action) : action());
  pending = task.catch(() => {});
  return task;
}

export default function ScummBenchSync({ catalog, items, disabled, editing }) {
  const [connected, setConnected] = useState(false);
  const [linked, setLinked] = useState(false);
  const [paired, setPaired] = useState(false);
  const [code, setCode] = useState("");
  const [playerError, setPlayerError] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [picker, setPicker] = useState(null);
  // Archive checks change status frequently. Only the membership matters.
  const revision = JSON.stringify(items.flatMap(item => item.versions.flatMap(({ source }) =>
    source ? [[source.id, source.fingerprint]] : [])));

  async function syncPlayer(action, selection) {
    const pairing = action === "pair";
    let player;
    try {
      const request = pairing ? newPlayerLink(code) : null;
      player = request?.link ?? await playerLink();
      if (action === "unpair" && player) {
        // Persist intent before contacting an offline dashboard. A later
        // removal or undo must never silently resume this connection.
        player = { ...player, disconnect: true };
        await playerLink(player);
      }
      const forgetting = action === "forget";
      const accepted = !forgetting && player && await sendSelection(player, selection, request?.code);
      if (!accepted || player.disconnect) {
        await playerLink(null);
        localStorage.removeItem(playerKey);
        setPaired(false);
        setPlayerError(forgetting || player?.disconnect ? "" : "Link expired. Generate a new code in your local dashboard.");
        return;
      }
      if (pairing) {
        await playerLink(player);
        localStorage.setItem(playerKey, "1");
        setCode("");
      }
      setPaired(true);
      setPlayerError("");
    } catch {
      setPlayerError(pairing ? "Could not pair. Check the code, dashboard and local network permission." :
        player?.disconnect ? "Disconnect pending. Reconnect the dashboard to clear its selection." :
        "Local sync paused. Check the dashboard and archive drive. ScummWEB will retry.");
    }
  }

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
        const bridge = localStorage.getItem(playerKey) === "1";
        if (!share && !link && !file && !bridge && action !== "pair") return;
        if ((action === "pair" && (link || bridge)) || (file && bridge)) {
          return setPlayerError("Disconnect the current local player first.");
        }
        if (action === "unpair" || action === "forget") return syncPlayer(action);
        const { ids, selection } = await savedLibrary(catalog);
        if (share) {
          localStorage.setItem(catalogKey, JSON.stringify(ids));
          setConnected(true);
        }
        if (bridge || action === "pair") await syncPlayer(action, selection);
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
      if (paired) setPlayerError("Could not read the saved library. ScummWEB will retry.");
      if (action || linked || connected) setError("ScummBench sync failed. Check browser storage and file permissions.");
    }
  }

  useEffect(() => {
    setPicker(typeof window.showSaveFilePicker === "function");
    function changed() {
      try {
        setConnected(localStorage.getItem(catalogKey) !== null);
        setLinked(localStorage.getItem(linkedKey) === "1");
        setPaired(localStorage.getItem(playerKey) === "1");
      } catch { /* Storage is optional until the user connects. */ }
    }
    changed();
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, []);

  useEffect(() => {
    if (catalog && picker !== null) void sync();
  }, [catalog, picker, revision]);

  useEffect(() => {
    if (!catalog || !paired) return;
    const retry = () => { if (!document.hidden) void sync(); };
    window.addEventListener("focus", retry);
    const timer = playerError ? window.setInterval(retry, 30000) : null;
    return () => {
      window.removeEventListener("focus", retry);
      window.clearInterval(timer);
    };
  }, [catalog, paired, playerError]);

  async function changePlayer() {
    setBusy(true);
    try { await sync(paired ? "unpair" : "pair"); }
    finally { setBusy(false); }
  }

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

  if (!editing) return (error || playerError) && <p className="library-edit-help" role="status">{error || playerError}</p>;
  return <section className="bench-sync" aria-label="ScummBench sync">
    <strong>ScummBench</strong>
    <p>Show included games and recognized imports on scummbench.tsilva.eu in this browser. Only catalog IDs are shared.</p>
    <button className="secondary-button" type="button" disabled={disabled || busy || !catalog}
      onClick={() => sync(connected ? "disconnect" : "connect")}>{connected ? "Disconnect ScummBench" : "Connect ScummBench"}</button>
    {!linked && <>
      <p>{paired ? "Local player paired. Saved ZIP and ISO selections sync automatically." :
        "For local agents, choose Pair local player on your local ScummBench dashboard. Only archive fingerprints are sent to this computer."}</p>
      {!paired && <input type="password" autoComplete="off" spellCheck={false} aria-label="Local pairing code"
        placeholder="Paste pairing code" value={code} onChange={event => setCode(event.target.value)} />}
      <button className="secondary-button" type="button" disabled={disabled || busy || !catalog ||
        (!paired && !/^[1-9]\d{0,4}-[a-f0-9]{24}$/.test(code.trim()))}
        onClick={changePlayer}>{paired ? "Disconnect paired player" : "Pair local player"}</button>
    </>}
    {playerError && <p role="status">{playerError}</p>}
    {paired && playerError && <>
      <p>If the dashboard changed ports, forget this link and pair again. Forgetting leaves the last selection on disk.</p>
      <button className="secondary-button" type="button" disabled={disabled || busy}
        onClick={() => sync("forget")}>Forget offline link</button>
    </>}
    {!paired && picker && <>
      <p>For local agents, save {selectionFile} beside your ZIPs and ISOs. ScummWEB updates the archive fingerprints automatically.</p>
      <button className="secondary-button" type="button" disabled={disabled || busy || !catalog}
        onClick={choose}>{linked ? "Reconnect local player" : "Connect local player"}</button>
      {linked && <button className="secondary-button" type="button" disabled={disabled || busy}
        onClick={() => sync("unlink")}>Disconnect local player</button>}
    </>}
    {!paired && picker === false &&
      <button className="secondary-button" type="button" disabled={disabled}
        onClick={() => downloadSelection(scummbenchSelection(items))}>Download local selection</button>}
    {error && <p role="status">{error}</p>}
  </section>;
}

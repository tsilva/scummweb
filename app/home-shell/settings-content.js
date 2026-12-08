"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ArrowDownUp, Check, ChevronDown, Download, Info, LoaderCircle, Save, Shield, Upload } from "lucide-react";
import { PrivacySettingsSwitches } from "../../lib/privacy-consent/controls";
import { readGameSources } from "../game-sources.mjs";
import "../styles/settings-details.css";
import DropboxRow, { useBrowserOnline } from "./dropbox-row";
import { collectSaveExport, dropboxSaveAccount, getDropboxState, hasDropboxSaveConnection, subscribeDropbox } from "../dropbox/runtime.mjs";
import { openSaveStorage } from "../../web-shell/save-storage.mjs";

const formatSaveCount = (count) => `${count} save ${count === 1 ? "file" : "files"}`;
const disconnected = () => false;
const exportStageLabels = {
  preparing: "Preparing export…",
  "check-dropbox": "Checking Dropbox for saves…",
  "read-device": "Reading saves on this device…",
  "collect-dropbox": "Downloading and verifying Dropbox saves…",
  zip: "Creating ZIP…",
};

export default function SettingsContent({ catalog, officialUrl, scummvmVersion, sourceInfoDate, working, transfer, setTransfer }) {
  const picker = useRef(null);
  const exportLink = useRef(null);
  const pendingImport = useRef(null);
  const reviewHeading = useRef(null);
  const exportControl = useRef(null);
  const exportButton = useRef(null);
  const exportScopeSelect = useRef(null);
  const returnExportFocus = useRef(false);
  const initialReadStarted = useRef(false);
  const [section, setSection] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [data, setData] = useState(null);
  const [review, setReview] = useState(null);
  const [archive, setArchive] = useState(null);
  const [exportStage, setExportStage] = useState(null);
  const [writtenCopies, setWrittenCopies] = useState(0);
  const [importGame, setImportGame] = useState("");
  const [needsImportGame, setNeedsImportGame] = useState(false);
  const [exportScope, setExportScope] = useState(null);
  const dropboxConnected = useSyncExternalStore(subscribeDropbox, hasDropboxSaveConnection, disconnected);
  const dropboxAccount = useSyncExternalStore(subscribeDropbox, dropboxSaveAccount, disconnected);
  const dropboxState = useSyncExternalStore(subscribeDropbox, getDropboxState, getDropboxState);
  const online = useBrowserOnline();
  const choosingScope = exportScope !== null;

  useEffect(() => {
    if (!archive) return;
    exportLink.current?.click();
    return () => URL.revokeObjectURL(archive.href);
  }, [archive]);

  useEffect(() => {
    if (review) reviewHeading.current?.focus();
  }, [review]);

  useEffect(() => {
    if (choosingScope) exportScopeSelect.current?.focus();
    else if (returnExportFocus.current) {
      returnExportFocus.current = false;
      exportButton.current?.focus();
    }
  }, [choosingScope]);

  async function refresh(storage) {
    const [{ getActiveSaveSets, getSaveDestinations }, sources] = await Promise.all([
      import("../save-backups/backups.mjs"), readGameSources(catalog, officialUrl),
    ]);
    const destinations = await getSaveDestinations(catalog, sources);
    const active = await getActiveSaveSets(storage ?? await openSaveStorage(), destinations, { includeDeleted: true });
    const result = { ...active, destinations };
    setData(result);
    return result;
  }

  async function run(operation, action) {
    if (working.current) return;
    working.current = true;
    setTransfer(operation);
    setArchive(null);
    setError("");
    setNotice("");
    try { await action(); }
    catch (failure) { setError(failure?.message || "Could not update saved games. Your current progress is still available."); }
    finally { working.current = false; setTransfer(null); setExportStage(null); }
  }

  useEffect(() => {
    if (initialReadStarted.current) return;
    initialReadStarted.current = true;
    void refresh().catch((failure) => {
      setError(failure?.message || "Could not load saved games.");
      setData({ sets: [], destinations: [], revision: "" });
    });
    // Load once per Settings opening, including when effects replay in development.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => () => exportControl.current?.abort(), []);

  async function prepareReview(sets, current, incomplete) {
    const { matchDestination } = await import("../save-backups/backups.mjs");
    const { preferredSaveMerge } = await import("../dropbox/save-merge.mjs");
    const used = new Set();
    const rows = await Promise.all(sets.map(async (set) => {
      const sourceSet = set;
      const destinationKey = matchDestination(set, current.destinations);
      const choice = used.has(destinationKey) || set.recovery ? "stored" : "imported";
      used.add(destinationKey);
      const active = current.sets.find((item) => item.destination.key === destinationKey);
      if (choice === "imported" && active && active.hash !== set.hash
          && !incomplete.some(entry => entry.destinationKey === destinationKey)) {
        set = (await preferredSaveMerge([set, active])).set;
      }
      return { set, sourceSet, destinationKey, choice };
    }));
    return rows;
  }

  async function download(cloud) {
    await run(cloud ? "export-dropbox" : "export", async () => {
      setExportStage("preparing");
      setWrittenCopies(0);
      const date = new Date().toISOString().slice(0, 10);
      let file;
      if (cloud) {
        // The native picker needs the original click, before imports or network requests.
        try {
          file = await window.showSaveFilePicker({ suggestedName: `scummweb-saves-${date}.zip`,
            types: [{ description: "ZIP archive", accept: { "application/zip": [".zip"] } }] });
        } catch (failure) {
          if (failure?.name === "AbortError") return;
          throw failure;
        }
      }

      const controller = new AbortController();
      if (file) exportControl.current = controller;
      try {
        const [{ withSaveLock, readSaveImportStamp }, transferZip, { readIncompleteSaveWrites }] = await Promise.all([
          import("../save-backups/backups.mjs"), import("../save-backups/scummvm-transfer.mjs"),
          import("../save-backups/incomplete-writes.mjs"),
        ]);
        const readBrowser = () => withSaveLock(async db => {
          controller.signal.throwIfAborted();
          const storage = await openSaveStorage(db);
          const current = await refresh(storage);
          return { ...current, incomplete: readIncompleteSaveWrites(storage, current.destinations, current.sets),
            imports: new Map(current.sets.map(({ destination }) => [destination.key, readSaveImportStamp(storage, destination.key)])) };
        });
        const options = { localOnly: !cloud, includeRecovery: false, requireDropbox: cloud,
          onStage: setExportStage, signal: controller.signal };
        if (file) {
          await transferZip.streamScummvmSaves(file, async add => {
            const { issues } = await collectSaveExport(readBrowser, { ...options, async writeSet(set) {
              if (await add(set)) setWrittenCopies(count => count + 1);
            } });
            if (issues.length) throw new Error(`The Dropbox backup could not be completed. ${issues.join(" ")}`);
            setExportStage("zip");
          }, { includeDesktopCheckpoints: false, signal: controller.signal });
          setNotice("Backup ZIP saved.");
        } else {
          const { sets, issues } = await collectSaveExport(readBrowser, options);
          if (issues.length && sets.every(set => !set.files.length)) throw new Error(issues.join(" "));
          setExportStage("zip");
          const blob = await transferZip.exportScummvmSaves(sets, { includeDesktopCheckpoints: false });
          const filename = `scummweb-saves-device${issues.length ? "-partial" : ""}-${date}.zip`;
          setArchive({ href: URL.createObjectURL(blob), filename, issues });
        }
      } catch (failure) {
        if (controller.signal.aborted) {
          setNotice("Backup canceled.");
          return;
        }
        if (file && ["QuotaExceededError", "NotReadableError"].includes(failure?.name)) {
          throw new Error("Could not save the ZIP. Check available space or choose another drive.");
        }
        throw failure;
      } finally {
        exportControl.current = null;
      }
    });
  }

  async function reviewImport(files, game = importGame) {
    await run("import", async () => {
      const [{ readSaveImport }, { applyImport, withSaveLock }, { readIncompleteSaveWrites }] = await Promise.all([
        import("../save-backups/scummvm-transfer.mjs"), import("../save-backups/backups.mjs"),
        import("../save-backups/incomplete-writes.mjs"),
      ]);
      const current = await withSaveLock(() => refresh());
      try {
        const sets = await readSaveImport(files, current.destinations, game);
        const rows = await withSaveLock(async db => {
          const storage = await openSaveStorage(db);
          const fresh = await refresh(storage);
          const incomplete = readIncompleteSaveWrites(storage, fresh.destinations, fresh.sets);
          const planned = await prepareReview(sets, fresh, incomplete);
          await applyImport({ storage, rows: planned, destinations: fresh.destinations, revision: fresh.revision,
            initialConfig: "[scummvm]\n", explicit: true, validateOnly: true });
          return planned;
        });
        setReview({ rows });
        pendingImport.current = null;
        setNeedsImportGame(false);
        setImportGame("");
      } catch (error) {
        if (error.kind === "choose-game") {
          pendingImport.current = files;
          setNeedsImportGame(true);
        }
        throw error;
      }
    });
  }

  async function chooseBackup(event) {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    if (files.length) await reviewImport(files);
  }

  async function chooseImportGame(event) {
    const game = event.target.value;
    setImportGame(game);
    if (game && pendingImport.current) await reviewImport(pendingImport.current, game);
  }

  async function confirmImport() {
    await run("import", async () => {
      const [{ applyImport, withSaveLock }, { readIncompleteSaveWrites }] = await Promise.all([
        import("../save-backups/backups.mjs"), import("../save-backups/incomplete-writes.mjs"),
      ]);
      await withSaveLock(async (db) => {
        const storage = await openSaveStorage(db);
        const current = await refresh(storage);
        let initialConfig;
        if (!current.hasRoot) {
          const response = await fetch("/scummvm.ini");
          if (!response.ok) throw new Error("Could not initialize save storage. Try again when online.");
          initialConfig = await response.text();
        }
        // Sync and native metadata checks can change the tree while review is
        // open. Recompute from the original incoming files under the lock, so
        // newly saved compatible slots are retained and current progress is
        // preserved before an intentional incoming overwrite.
        const incomplete = readIncompleteSaveWrites(storage, current.destinations, current.sets);
        const rows = await prepareReview(review.rows.map(row => row.sourceSet), current, incomplete);
        await applyImport({ storage, rows, revision: current.revision,
          destinations: current.destinations, initialConfig, explicit: true, importAccount: dropboxSaveAccount() });
        await refresh(storage);
      });
      window.dispatchEvent(new Event("scummweb:saves-changed"));
      setNotice("Saves imported.");
      setReview(null);
    });
  }

  const loadingSaves = !data;
  const busy = Boolean(transfer);
  const transferDisabled = busy || loadingSaves;
  const canStreamDropbox = typeof window !== "undefined" && typeof window.showSaveFilePicker === "function";
  const dropboxAvailable = dropboxConnected && online && dropboxState.phase !== "reconnect";
  const canIncludeDropbox = dropboxAvailable && canStreamDropbox;
  const canExportDevice = Boolean(data?.sets.some(({ files }) => files.length) || dropboxAccount);
  const exportDisabled = transferDisabled || (choosingScope
    ? !(exportScope === "dropbox" ? canIncludeDropbox : canExportDevice)
    : !(canExportDevice || canIncludeDropbox));
  const exportingDropbox = transfer === "export-dropbox";
  const exporting = transfer === "export" || exportingDropbox;
  const unmatchedCount = review?.rows.filter((row) => !row.destinationKey).length ?? 0;
  const replacingProgress = review?.rows.some((row) => row.choice === "imported" && data.sets.some((set) =>
    set.destination.key === row.destinationKey && set.hash !== row.set.hash));

  function exportSaves(event) {
    event.preventDefault();
    if (exportDisabled) return;
    if (!choosingScope && canIncludeDropbox) {
      setExportScope("device");
      return;
    }
    setExportScope(null);
    return download(exportScope === "dropbox");
  }

  function cancelExportScope() {
    returnExportFocus.current = true;
    setExportScope(null);
  }

  return <>
    {error && <p className="settings-error" role="alert">{error}</p>}
    <p className="settings-status" role="status">{notice}</p>
    <button type="button" className={`settings-section-heading ${section === "saves" ? "is-active" : ""}`}
      aria-expanded={section === "saves"} aria-controls="settings-saves"
      onClick={() => setSection(section === "saves" ? "" : "saves")}>
      <Save size={24} /><span>Saved games</span><ChevronDown size={20} />
    </button>
    <section id="settings-saves" hidden={section !== "saves"} aria-busy={transfer === "import"}>
      {!review && <>
        <DropboxRow />
        <div className="settings-action-block"><ArrowDownUp size={25} aria-hidden="true" />
          <div><h3>Transfer saves</h3><p>Export a ZIP or import ScummVM saves.</p></div>
          <form className="settings-transfer-actions" aria-busy={loadingSaves} onSubmit={exportSaves}>
            {choosingScope && <div className="settings-export-scope" id="settings-export-scope">
              <label className="settings-save-choice">Export from
                <select ref={exportScopeSelect} value={exportScope} onChange={(event) => setExportScope(event.target.value)}>
                  <option value="device">This device</option>
                  <option value="dropbox" disabled={!canIncludeDropbox}>This device + Dropbox</option>
                </select>
              </label>
              <button type="button" className="secondary-button settings-export-scope-cancel" onClick={cancelExportScope}>Cancel</button>
              {exportScope === "dropbox" && !canIncludeDropbox && <p role="status">Dropbox export is unavailable. Choose This device or try again.</p>}
              {exportScope === "device" && !canExportDevice && <p role="status">No saves are available on this device.</p>}
            </div>}
            <button ref={exportButton} type="submit" className="secondary-button settings-wide" disabled={exportDisabled}
              aria-expanded={canIncludeDropbox || choosingScope ? choosingScope : undefined}
              aria-controls={choosingScope ? "settings-export-scope" : undefined}>
              {exporting ? <LoaderCircle size={20} className="settings-export-spinner" aria-hidden="true" /> : <Download size={20} aria-hidden="true" />}
              <span>{exporting ? "Exporting…" : "Export saves"}</span>
            </button>
            <button type="button" className="launch-button settings-wide" disabled={transferDisabled} onClick={() => picker.current.click()}><Upload size={20} aria-hidden="true" />Import saves</button>
            <p className="settings-export-progress" role="status">{exporting && exportStageLabels[exportStage]}
              {exportingDropbox && writtenCopies > 0 && ` ${writtenCopies} ${writtenCopies === 1 ? "copy" : "copies"} added.`}
            </p>
            {exportingDropbox && <button type="button" className="secondary-button settings-wide settings-export-cancel"
              onClick={() => exportControl.current?.abort()} disabled={!exportControl.current}>Cancel backup</button>}
            {dropboxAvailable && !canStreamDropbox && <p className="settings-export-compatibility">To export Dropbox saves, use a browser with a save file picker, such as Chrome.</p>}
            <p className="settings-status settings-export-status" role="status">{archive && <>
              Save ZIP ready. <a ref={exportLink} href={archive.href} download={archive.filename}>Download ZIP</a>
              {archive.issues.length > 0 && <>. {archive.issues.join(" ")}</>}
            </>}</p>
          </form>
          {needsImportGame && <label className="settings-save-choice">Game for imported saves
            <select value={importGame} disabled={busy} onChange={chooseImportGame}>
              <option value="">Detect automatically</option>
              {data.destinations.filter(({ key }) => key !== "shared").map(({ key, title }) => <option key={key} value={key}>{title}</option>)}
            </select>
          </label>}
        </div>
      </>}
      {review && <div className="settings-review"><h3 tabIndex={-1} ref={reviewHeading}>Review import</h3>
        <p>Saves are matched to their games automatically. Games missing from this backup stay unchanged.</p>
        {review.rows.map((row, index) => {
          if (!row.destinationKey) return null;
          const active = data.sets.find((set) => set.destination.key === row.destinationKey);
          const identical = active?.hash === row.set.hash;
          return <fieldset key={index} className="settings-review-game"><legend>{row.set.destination.title}</legend>
            {identical ? <p className="settings-active"><Check size={17} />Identical saves — nothing to change.</p>
              : <p>{formatSaveCount(row.set.files.length)} · {row.choice === "stored" ? "Keep as a backup" : "Ready to import"}</p>}
          </fieldset>;
        })}
        {unmatchedCount > 0 && <fieldset className="settings-review-game">
          <legend>{unmatchedCount} unmatched save {unmatchedCount === 1 ? "set" : "sets"}</legend>
          <p>These saves will be kept as backups. Add the matching game to find them under Backed-up saves in Load Game.</p>
        </fieldset>}
        {replacingProgress && <p className="settings-reassurance">Your current progress will be kept as a backup.</p>}
        <div className="settings-review-actions"><button type="button" className="secondary-button" disabled={busy} onClick={() => setReview(null)}>Cancel</button>
          <button type="button" className="launch-button" disabled={busy} onClick={confirmImport}>Import saves</button></div>
      </div>}
    </section>
    <button type="button" className={`settings-section-heading ${section === "privacy" ? "is-active" : ""}`}
      aria-expanded={section === "privacy"} aria-controls="settings-privacy"
      onClick={() => setSection(section === "privacy" ? "" : "privacy")}>
      <Shield size={24} aria-hidden="true" /><span>Privacy</span><ChevronDown size={20} aria-hidden="true" />
    </button>
    <section id="settings-privacy" hidden={section !== "privacy"} aria-label="Privacy permissions">
      <PrivacySettingsSwitches />
    </section>
    <button type="button" className={`settings-section-heading ${section === "about" ? "is-active" : ""}`}
      aria-expanded={section === "about"} aria-controls="settings-about" onClick={() => setSection(section === "about" ? "" : "about")}>
      <Info size={24} /><span>About</span><ChevronDown size={20} />
    </button>
    <section id="settings-about" hidden={section !== "about"}>
      <h3>ScummWEB</h3>
      <p>Classic adventures in your browser.</p>
      <p>ScummWEB is an independent browser frontend for ScummVM. It is not affiliated with, endorsed by, or sponsored by the ScummVM project.</p>
      <p>ScummVM {scummvmVersion}<br />Bundle built {sourceInfoDate}.</p>
      <a href="https://www.scummvm.org/" target="_blank" rel="noreferrer">Visit ScummVM</a>
    </section>
    <input ref={picker} type="file" multiple aria-label="Choose ScummVM save files or a ZIP" hidden onChange={chooseBackup} />
  </>;
}

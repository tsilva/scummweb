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

export default function SettingsContent({ catalog, officialUrl, scummvmVersion, sourceInfoDate, working, transfer, setTransfer }) {
  const picker = useRef(null);
  const exportLink = useRef(null);
  const pendingImport = useRef(null);
  const reviewHeading = useRef(null);
  const initialReadStarted = useRef(false);
  const [section, setSection] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [data, setData] = useState(null);
  const [review, setReview] = useState(null);
  const [archive, setArchive] = useState(null);
  const [importGame, setImportGame] = useState("");
  const [needsImportGame, setNeedsImportGame] = useState(false);
  const [cloudExportFailed, setCloudExportFailed] = useState(false);
  const dropboxConnected = useSyncExternalStore(subscribeDropbox, hasDropboxSaveConnection, disconnected);
  const dropboxAccount = useSyncExternalStore(subscribeDropbox, dropboxSaveAccount, disconnected);
  const dropboxState = useSyncExternalStore(subscribeDropbox, getDropboxState, getDropboxState);
  const online = useBrowserOnline();
  const debugFlag = new URLSearchParams(window.location.search).get("debug");
  const debugExport = debugFlag === "" || debugFlag === "1" || debugFlag === "true";

  useEffect(() => {
    if (!archive) return;
    exportLink.current?.click();
    return () => URL.revokeObjectURL(archive.href);
  }, [archive]);

  useEffect(() => {
    if (review) reviewHeading.current?.focus();
  }, [review]);

  async function refresh(storage) {
    const [{ getActiveSaveSets, getSaveDestinations, readStoredSets }, sources] = await Promise.all([
      import("../save-backups/backups.mjs"), readGameSources(catalog, officialUrl),
    ]);
    const destinations = await getSaveDestinations(catalog, sources);
    const [active, stored] = await Promise.all([
      (storage ? Promise.resolve(storage) : openSaveStorage()).then(view => getActiveSaveSets(view, destinations, { includeDeleted: true })),
      readStoredSets(),
    ]);
    const result = { ...active, stored, destinations };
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
    finally { working.current = false; setTransfer(null); }
  }

  useEffect(() => {
    if (initialReadStarted.current) return;
    initialReadStarted.current = true;
    void refresh().catch((failure) => {
      setError(failure?.message || "Could not load saved games.");
      setData({ sets: [], stored: [], destinations: [], revision: "" });
    });
    // Load once per Settings opening, including when effects replay in development.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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

  async function download(localOnly, operation) {
    await run(operation, async () => {
      const [{ withSaveLock, readSaveImportStamp }, { exportScummvmSaves }, { readIncompleteSaveWrites }] = await Promise.all([
        import("../save-backups/backups.mjs"), import("../save-backups/scummvm-transfer.mjs"),
        import("../save-backups/incomplete-writes.mjs"),
      ]);
      const { sets, issues } = await collectSaveExport(() => withSaveLock(async db => {
        const storage = await openSaveStorage(db);
        const current = await refresh(storage);
        return { ...current, incomplete: readIncompleteSaveWrites(storage, current.destinations, current.sets),
          imports: new Map(current.sets.map(({ destination }) => [destination.key, readSaveImportStamp(storage, destination.key)])) };
      }), { localOnly }).catch((failure) => {
        if (!localOnly && dropboxConnected) setCloudExportFailed(true);
        throw failure;
      });
      if (!localOnly) setCloudExportFailed(false);
      if (issues.length && sets.every(set => !set.files.length)) throw new Error(issues.join(" "));
      const blob = await exportScummvmSaves(sets);
      const scope = localOnly ? "-browser" : "";
      const filename = `scummweb-saves${scope}${issues.length ? "-partial" : ""}-${new Date().toISOString().slice(0, 10)}.zip`;
      setArchive({ href: URL.createObjectURL(blob), filename, issues });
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
  const hasSaves = data?.sets.some(({ files }) => files.length > 0) || Boolean(data?.stored.length);
  const exportDisabled = transferDisabled || !(hasSaves || dropboxConnected || dropboxAccount);
  const primaryExporting = transfer === "primary-export";
  const browserExporting = transfer === "browser-export";
  const deviceExportOnly = dropboxConnected && (!online || dropboxState.phase === "reconnect");
  const showBrowserExport = browserExporting || !deviceExportOnly && (debugExport || dropboxConnected && (cloudExportFailed || dropboxState.dropboxFull));
  const describeDeviceExport = dropboxConnected && (deviceExportOnly || showBrowserExport);
  const deviceExportLabel = debugExport ? "Export browser saves" : "Export saves from this device";
  const primaryExportLabel = deviceExportOnly ? deviceExportLabel : "Export saves";
  const unmatchedCount = review?.rows.filter((row) => !row.destinationKey).length ?? 0;
  const replacingProgress = review?.rows.some((row) => row.choice === "imported" && data.sets.some((set) =>
    set.destination.key === row.destinationKey && set.hash !== row.set.hash));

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
          <div><h3>Transfer saves</h3><p>Export your saves, including synced Dropbox saves, or import ScummVM saves.</p></div>
          <div className="settings-transfer-actions" aria-busy={loadingSaves}>
            <button type="button" className="secondary-button settings-wide"
              aria-describedby={deviceExportOnly ? "settings-device-export-note" : undefined}
              disabled={exportDisabled} onClick={() => download(deviceExportOnly, "primary-export")}>
              {primaryExporting ? <LoaderCircle size={20} className="settings-export-spinner" aria-hidden="true" /> : <Download size={20} aria-hidden="true" />}
              <span aria-live="polite" aria-atomic="true">{primaryExporting ? "Exporting…" : primaryExportLabel}</span>
            </button>
            <button type="button" className="launch-button settings-wide" disabled={transferDisabled} onClick={() => picker.current.click()}><Upload size={20} aria-hidden="true" />Import saves</button>
            {showBrowserExport && <button type="button" className="secondary-button settings-browser-export" disabled={exportDisabled}
              aria-describedby={describeDeviceExport ? "settings-device-export-note" : undefined} onClick={() => download(true, "browser-export")}>
              {browserExporting ? <LoaderCircle size={16} className="settings-export-spinner" aria-hidden="true" /> : <Download size={16} aria-hidden="true" />}
              <span aria-live="polite" aria-atomic="true">{browserExporting ? "Exporting…" : deviceExportLabel}</span>
            </button>}
            {describeDeviceExport && <p id="settings-device-export-note" className="settings-device-export-note">A device-only ZIP may be missing saves stored only in Dropbox.</p>}
            <p className="settings-status settings-export-status" role="status">{archive && <>
              Save ZIP ready. <a ref={exportLink} href={archive.href} download={archive.filename}>Download ZIP</a>
              {archive.issues.length > 0 && <>. {archive.issues.join(" ")}</>}
            </>}</p>
          </div>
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

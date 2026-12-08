"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ArrowDownUp, ChevronDown, Download, Info, LoaderCircle, Save, Shield, Upload } from "lucide-react";
import { PrivacySettingsSwitches } from "../../lib/privacy-consent/controls";
import { readGameSources } from "../game-sources.mjs";
import "../styles/settings-details.css";
import DropboxRow, { useBrowserOnline } from "./dropbox-row";
import SaveTransferProgress from "./save-transfer-progress";
import SaveOperationProgress from "./save-operation-progress";
import { estimatingSaveProgress, trackSaveOperation } from "../save-backups/operation-progress.mjs";
import { collectSaveExport, dropboxSaveAccount, findDropboxImportMatches, getDropboxState, hasDropboxSaveConnection, subscribeDropbox } from "../dropbox/runtime.mjs";
import { openSaveStorage } from "../../web-shell/save-storage.mjs";

const formatSaveCount = (count) => `${count} save ${count === 1 ? "file" : "files"}`;
const disconnected = () => false;
const exportStageLabels = {
  preparing: "Preparing export…",
  "check-dropbox": "Checking Dropbox for saves…",
  "read-device": "Reading saves on this device…",
  "collect-dropbox": "Downloading Dropbox saves…",
  zip: "Writing ZIP…",
  finish: "Finishing ZIP…",
};

export default function SettingsContent({ catalog, officialUrl, scummvmVersion, sourceInfoDate, working, transfer, setTransfer }) {
  const picker = useRef(null);
  const exportLink = useRef(null);
  const pendingImport = useRef(null);
  const reviewHeading = useRef(null);
  const exportControl = useRef(null);
  const initialReadStarted = useRef(false);
  const [section, setSection] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [data, setData] = useState(null);
  const [review, setReview] = useState(null);
  const [archive, setArchive] = useState(null);
  const [exportStage, setExportStage] = useState(null);
  const [exportActivity, setExportActivity] = useState(null);
  const [overallProgress, setOverallProgress] = useState(null);
  const [importGame, setImportGame] = useState("");
  const [needsImportGame, setNeedsImportGame] = useState(false);
  const dropboxConnected = useSyncExternalStore(subscribeDropbox, hasDropboxSaveConnection, disconnected);
  const dropboxAccount = useSyncExternalStore(subscribeDropbox, dropboxSaveAccount, disconnected);
  const dropboxState = useSyncExternalStore(subscribeDropbox, getDropboxState, getDropboxState);
  const online = useBrowserOnline();

  useEffect(() => {
    if (!archive) return;
    exportLink.current?.click();
    return () => URL.revokeObjectURL(archive.href);
  }, [archive]);

  useEffect(() => {
    if (review) reviewHeading.current?.focus();
  }, [review]);

  async function readDestinations() {
    const [{ getSaveDestinations }, sources] = await Promise.all([
      import("../save-backups/backups.mjs"), readGameSources(catalog, officialUrl),
    ]);
    return getSaveDestinations(catalog, sources);
  }

  async function refresh(storage) {
    const [{ getActiveSaveSets }, destinations] = await Promise.all([
      import("../save-backups/backups.mjs"), readDestinations(),
    ]);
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
    setOverallProgress(null);
    try { await action(); }
    catch (failure) { setError(failure?.message || "Could not update saved games. Your current progress is still available."); }
    finally { working.current = false; setTransfer(null); updateExportStage(null); }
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

  useEffect(() => {
    const stopExport = () => exportControl.current?.abort();
    window.addEventListener("pagehide", stopExport);
    return () => {
      window.removeEventListener("pagehide", stopExport);
      stopExport();
    };
  }, []);

  async function prepareReview(sets, current, incomplete) {
    const { matchDestination, readStoredSets } = await import("../save-backups/backups.mjs");
    const { preferredSaveMerge } = await import("../dropbox/save-merge.mjs");
    const used = new Set(), pending = new Set(incomplete.map(({ destinationKey }) => destinationKey));
    const activeByDestination = new Map(), destinations = new Map(current.destinations.map(item => [item.key, item]));
    for (const set of current.sets) {
      const { key } = set.destination;
      if (pending.has(key)) continue;
      if (!activeByDestination.has(key)) activeByDestination.set(key, []);
      activeByDestination.get(key).push(set);
    }
    const rows = sets.map(sourceSet => {
      const destinationKey = matchDestination(sourceSet, current.destinations);
      const destination = destinations.get(destinationKey) ?? sourceSet.destination;
      const choice = !destinationKey || used.has(destinationKey) || sourceSet.recovery ? "stored" : "imported";
      used.add(destinationKey);
      return { sourceSet, destination, destinationKey, choice };
    });
    const recoveryDestinations = new Map(rows.filter(({ choice }) => choice === "stored")
      .map(({ destination }) => [destination.key, destination]));
    const stored = recoveryDestinations.size ? await readStoredSets([...recoveryDestinations.values()]) : [];
    return Promise.all(rows.map(async row => {
      let set = row.sourceSet;
      const activeSets = activeByDestination.get(row.destination.key) ?? [];
      const active = activeSets[0];
      if (row.choice === "imported" && active && active.hash !== set.hash) {
        set = (await preferredSaveMerge([set, active])).set;
      }
      const unchanged = row.choice === "imported" ? active?.hash === set.hash
        : [...activeSets, ...stored].some(copy => copy.hash === set.hash && matchDestination(copy, [row.destination]));
      return { ...row, set, unchanged };
    }));
  }

  function updateExportStage(stage) {
    setExportStage(stage);
    setExportActivity(null);
  }

  function startTransferProgress(operation) {
    const report = progress => setOverallProgress({ operation, progress });
    report(estimatingSaveProgress);
    return trackSaveOperation(report);
  }

  async function download(cloud) {
    await run(cloud ? "export-dropbox" : "export", async () => {
      updateExportStage("preparing");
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

      const progress = startTransferProgress("export");
      const controller = new AbortController();
      exportControl.current = controller;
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
          onStage: updateExportStage, onProgress: setExportActivity, signal: controller.signal };
        const zipOptions = { includeDesktopCheckpoints: false, onProgress: setExportActivity, signal: controller.signal };
        if (file) {
          await transferZip.streamScummvmSaves(file, async writeSet => {
            const { issues } = await collectSaveExport(readBrowser, { ...options, writeSet, onOverallProgress: progress.update });
            if (issues.length) throw new Error(`The Dropbox backup could not be completed. ${issues.join(" ")}`);
            updateExportStage("finish");
          }, zipOptions);
          progress.finish();
          setNotice("Backup ZIP saved.");
        } else {
          const { sets, issues } = await collectSaveExport(readBrowser, options);
          if (issues.length && sets.every(set => !set.files.length)) throw new Error(issues.join(" "));
          updateExportStage("zip");
          const blob = await transferZip.exportScummvmSaves(sets, { ...zipOptions, onOverallProgress: progress.update });
          progress.finish();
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
      const progress = startTransferProgress("import");
      const [{ readSaveImport }, { applyImport, withSaveLock }, { readIncompleteSaveWrites }] = await Promise.all([
        import("../save-backups/scummvm-transfer.mjs"), import("../save-backups/backups.mjs"),
        import("../save-backups/incomplete-writes.mjs"),
      ]);
      const readState = async db => {
        const storage = await openSaveStorage(db);
        const current = await refresh(storage);
        return { storage, current, incomplete: readIncompleteSaveWrites(storage, current.destinations, current.sets) };
      };
      const validate = ({ storage, current }, rows) => {
        if (rows.length) return applyImport({ storage, rows, destinations: current.destinations, revision: current.revision,
          initialConfig: "[scummvm]\n", explicit: true, validateOnly: true });
      };
      try {
        const sets = await readSaveImport(files, await readDestinations(), game, { onOverallProgress: progress.update });
        progress.finish();
        const plan = await withSaveLock(async db => {
          const state = await readState(db);
          const rows = (await prepareReview(sets, state.current, state.incomplete)).filter(row => !row.unchanged);
          const linked = rows.length > 0 && hasDropboxSaveConnection();
          const checkDropbox = linked && online && getDropboxState().phase !== "reconnect";
          if (!checkDropbox) await validate(state, rows);
          return { rows, checkDropbox, dropboxUnavailable: linked && !checkDropbox };
        });
        let { rows, dropboxUnavailable } = plan;
        if (plan.checkDropbox) {
          setTransfer("import-dropbox");
          const account = dropboxSaveAccount();
          let matches = new Set();
          dropboxUnavailable = true;
          try {
            const checked = await findDropboxImportMatches(rows);
            if (account === dropboxSaveAccount()) {
              matches = checked.matches;
              dropboxUnavailable = checked.unavailable;
            }
          } catch {
            // Local imports remain available if Dropbox cannot be checked.
          }
          const pending = new Set(rows.filter(row => !matches.has(row.sourceSet)).map(row => row.sourceSet));
          rows = pending.size ? await withSaveLock(async db => {
            const state = await readState(db);
            const changes = (await prepareReview(sets, state.current, state.incomplete))
              .filter(row => pending.has(row.sourceSet) && !row.unchanged);
            await validate(state, changes);
            return changes;
          }) : [];
        }
        if (rows.length) setReview({ sets, rows, dropboxUnavailable });
        else setNotice("No changes.");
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
      const changed = await withSaveLock(async (db) => {
        const storage = await openSaveStorage(db);
        const current = await refresh(storage);
        // Recompute the reviewed changes using the original sets, preserving
        // their current/recovery roles when some rows already matched.
        const reviewedSets = new Set(review.rows.map(row => row.sourceSet));
        const incomplete = readIncompleteSaveWrites(storage, current.destinations, current.sets);
        const rows = (await prepareReview(review.sets, current, incomplete))
          .filter(row => reviewedSets.has(row.sourceSet) && !row.unchanged);
        if (!rows.length) return false;
        let initialConfig;
        if (!current.hasRoot) {
          const response = await fetch("/scummvm.ini");
          if (!response.ok) throw new Error("Could not initialize save storage. Try again when online.");
          initialConfig = await response.text();
        }
        await applyImport({ storage, rows, revision: current.revision,
          destinations: current.destinations, initialConfig, explicit: true, importAccount: dropboxSaveAccount() });
        await refresh(storage);
        return true;
      });
      if (changed) window.dispatchEvent(new Event("scummweb:saves-changed"));
      setNotice(changed ? "Saves imported." : "No changes.");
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
  const exportDisabled = transferDisabled || !(canExportDevice || canIncludeDropbox);
  const exporting = transfer === "export" || transfer === "export-dropbox";
  const readingImport = transfer === "import" && !review;
  const checkingDropbox = transfer === "import-dropbox";
  const finishedExport = overallProgress?.operation === "export" && overallProgress.progress.percentage === 100;
  const unmatchedCount = review?.rows.filter((row) => !row.destinationKey).length ?? 0;
  const replacingProgress = review?.rows.some((row) => row.choice === "imported" && data.sets.some((set) =>
    set.destination.key === row.destinationKey && set.hash !== row.set.hash));

  const feedback = <>
    {error && <p className="settings-error" role="alert">{error}</p>}
    <p className="settings-status" role="status">{notice}</p>
  </>;

  return <>
    <button type="button" className={`settings-section-heading ${section === "saves" ? "is-active" : ""}`}
      aria-expanded={section === "saves"} aria-controls="settings-saves"
      onClick={() => setSection(section === "saves" ? "" : "saves")}>
      <Save size={24} /><span>Saved games</span><ChevronDown size={20} />
    </button>
    <section id="settings-saves" hidden={section !== "saves"} aria-busy={transfer === "import" || checkingDropbox}>
      {!review && <>
        <DropboxRow canExportDropbox={canIncludeDropbox} />
        <div className="settings-action-block"><ArrowDownUp size={25} aria-hidden="true" />
          <div><h3>Transfer saves</h3><p>Export a ZIP of current saves from {canIncludeDropbox ? "this device and Dropbox" : "this device"}.</p></div>
          <div className="settings-transfer-actions" aria-busy={loadingSaves}>
            <button type="button" className="secondary-button settings-wide" disabled={exportDisabled}
              onClick={() => download(canIncludeDropbox)}>
              {exporting ? <LoaderCircle size={20} className="settings-export-spinner" aria-hidden="true" /> : <Download size={20} aria-hidden="true" />}
              <span>{exporting ? "Exporting…" : "Export saves"}</span>
            </button>
            <button type="button" className="launch-button settings-wide" disabled={transferDisabled} onClick={() => picker.current.click()}>
              {readingImport || checkingDropbox ? <LoaderCircle size={20} className="settings-export-spinner" aria-hidden="true" /> : <Upload size={20} aria-hidden="true" />}
              {checkingDropbox ? "Checking Dropbox…" : readingImport ? "Reading saves…" : "Import saves"}
            </button>
            {(exporting || readingImport || finishedExport) &&
              <SaveOperationProgress label={readingImport ? "Import progress" : "Export progress"} progress={overallProgress?.progress} />}
            <SaveTransferProgress activity={exporting ? exportActivity : null} fallback={exporting ? exportStageLabels[exportStage] : ""}
              exportProgress />
            {dropboxAvailable && !canStreamDropbox && <p className="settings-export-compatibility">To export Dropbox saves, use a browser with a save file picker, such as Chrome.</p>}
            <p className="settings-status settings-export-status" role="status">{archive && <>
              Save ZIP ready. <a ref={exportLink} href={archive.href} download={archive.filename}>Download ZIP</a>
              {archive.issues.length > 0 && <>. {archive.issues.join(" ")}</>}
            </>}</p>
            <div className="settings-transfer-feedback">{feedback}</div>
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
        {review.dropboxUnavailable && <p>Dropbox saves could not be fully checked.</p>}
        {review.rows.map((row, index) => {
          if (!row.destinationKey) return null;
          return <fieldset key={index} className="settings-review-game"><legend>{row.set.destination.title}</legend>
            <p>{formatSaveCount(row.set.files.length)} · {row.choice === "stored" ? "Keep as a backup" : "Ready to import"}</p>
          </fieldset>;
        })}
        {unmatchedCount > 0 && <fieldset className="settings-review-game">
          <legend>{unmatchedCount} unmatched save {unmatchedCount === 1 ? "set" : "sets"}</legend>
          <p>These saves will be kept as backups. Add the matching game to find them under Backed-up saves in Load Game.</p>
        </fieldset>}
        {replacingProgress && <p className="settings-reassurance">Your current progress will be kept as a backup.</p>}
        <div className="settings-review-actions"><button type="button" className="secondary-button" disabled={busy} onClick={() => setReview(null)}>Cancel</button>
          <button type="button" className="launch-button" disabled={busy} onClick={confirmImport}>{busy ? "Importing…" : "Import saves"}</button></div>
        {feedback}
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

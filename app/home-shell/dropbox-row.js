"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { Check, LoaderCircle } from "lucide-react";
import DropboxIcon from "./dropbox-icon";
import { connectDropbox, disconnectDropbox, dropboxConfigured, getDropboxState, hasEvictedDropboxSaves, subscribeDropbox } from "../dropbox/runtime.mjs";
import SaveTransferProgress from "./save-transfer-progress";
import SaveOperationProgress from "./save-operation-progress";
import { estimatingSaveProgress } from "../save-backups/operation-progress.mjs";

const labels = {
  disconnected: "New saves are stored on this device.", connecting: "Connecting…", disconnecting: "Disconnecting…",
  preparing: "Preparing saves…", syncing: "Syncing saves…",
  waiting: "Saves waiting to sync",
};

function subscribeConnectivity(listener) {
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);
  return () => {
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
  };
}

function isOnline() {
  return navigator.onLine !== false;
}

export function useBrowserOnline() {
  return useSyncExternalStore(subscribeConnectivity, isOnline, () => true);
}

export default function DropboxRow({ canExportDropbox = false } = {}) {
  const state = useSyncExternalStore(subscribeDropbox, getDropboxState, getDropboxState);
  const online = useBrowserOnline();
  const [disconnecting, setDisconnecting] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [notice, setNotice] = useState("");
  const configured = dropboxConfigured();
  const phase = disconnecting ? "disconnecting" : state.phase;
  const connected = !["disconnected", "connecting"].includes(phase);
  const reconnect = phase === "reconnect";
  const showConnect = !connected || reconnect;
  const offline = !online && connected && !reconnect && !disconnecting;
  const busy = !offline && ["connecting", "preparing", "syncing", "disconnecting"].includes(phase);
  const upToDate = !offline && phase === "connected" && state.verified;
  const syncing = !offline && phase === "syncing";
  const transfer = syncing ? state.transferProgress : null;
  const overall = syncing ? state.overallProgress ?? estimatingSaveProgress
    : upToDate && state.overallProgress?.percentage === 100 ? state.overallProgress : null;
  const spinner = busy && <LoaderCircle size={18} className="dropbox-spinner" aria-hidden="true" />;
  let label = labels[phase] || (state.checking ? labels.syncing : "Connected");
  if (offline) label = "Offline · New saves stay on this device";
  if (upToDate) label = "Saves up to date";

  let description = "";
  if (phase === "disconnected") {
    if (!configured) description = "Dropbox sync is unavailable.";
    else if (!online) description = "Go online to connect Dropbox.";
    else description = "Connect to sync your saves and Recently Played activity to your Dropbox app folder.";
  } else if (offline) {
    description = "Sync resumes automatically when you’re back online.";
  } else if (reconnect && !online) {
    description = "Go online to reconnect Dropbox.";
  }

  let message = !busy && (notice || (!offline && state.message));
  if (reconnect && (!message || message === "Reconnect Dropbox to sync your saves.")) {
    message = "Reconnect to sync your saves";
  }
  useEffect(() => setNotice(""), [state.phase, state.message]);
  useEffect(() => {
    if (state.phase === "disconnected") setConfirmDisconnect(false);
  }, [state.phase]);
  async function connect() {
    setNotice("");
    try { await connectDropbox(); }
    catch (error) { setNotice(error.message); }
  }

  async function disconnect() {
    setNotice("");
    setDisconnecting(true);
    try {
      if (!confirmDisconnect && await hasEvictedDropboxSaves()) {
        setConfirmDisconnect(true);
        return;
      }
      await disconnectDropbox();
      setConfirmDisconnect(false);
    }
    catch (error) { setNotice(error.message); }
    finally { setDisconnecting(false); }
  }
  return <div className="settings-action-block dropbox-settings">
    <DropboxIcon />
    <div>
      <h3 tabIndex={-1}>Dropbox sync</h3>
      <div role="status">
        {!syncing && !reconnect && <p className="dropbox-status" data-state={offline || phase === "waiting" ? "attention" : phase}>
          {spinner}
          {upToDate && <Check size={16} className="dropbox-check" aria-hidden="true" />}
          {label}
        </p>}
        {description && <p>{description}
          {phase === "disconnected" && configured && online && (
            <> <a href="/privacy#dropbox-sync">Privacy details</a></>
          )}
        </p>}
        {message && <p className="dropbox-notice">{message}</p>}
        {confirmDisconnect && <p className="dropbox-notice">
          Some saves are only in Dropbox. {canExportDropbox
            ? "Use Export saves to keep a copy before disconnecting."
            : "Reconnect Dropbox later to access those saves."}
        </p>}
      </div>
      <SaveOperationProgress label="Sync progress" labelIcon={syncing && spinner} progress={overall} />
      {transfer?.title && <SaveTransferProgress activity={transfer} />}
    </div>
    <div className="dropbox-actions">
      {showConnect && <button type="button" className="secondary-button" data-reconnect={reconnect || undefined} aria-label={reconnect ? undefined : "Connect Dropbox"}
        disabled={busy || !configured || !online} onClick={connect}>{reconnect ? "Reconnect" : "Connect"}</button>}
      {connected && confirmDisconnect && <button type="button" className="secondary-button"
        disabled={disconnecting} onClick={() => setConfirmDisconnect(false)}>Keep connected</button>}
      {connected && <button type="button" className="secondary-button" aria-label="Disconnect Dropbox"
        disabled={disconnecting} onClick={disconnect}>
        Disconnect
      </button>}
    </div>
  </div>;
}

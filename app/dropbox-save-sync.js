"use client";

import { useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";
import { dropboxEnabled } from "./dropbox/bridge.mjs";
import DropboxIcon from "./home-shell/dropbox-icon";

export default function DropboxSaveSync() {
  const [state, setState] = useState(null);
  useEffect(() => {
    let stopped = false, cleanup, unsubscribe;
    async function start() {
      if (!dropboxEnabled() || cleanup) return;
      const runtime = await import("./dropbox/runtime.mjs");
      if (stopped || cleanup || !dropboxEnabled()) return;
      const refresh = () => setState(runtime.getDropboxState());
      unsubscribe = runtime.subscribeDropbox(refresh);
      cleanup = runtime.startDropboxSync();
      refresh();
    }
    void start();
    window.addEventListener("scummweb:dropbox-connection", start);
    window.addEventListener("storage", start);
    return () => { stopped = true; cleanup?.(); unsubscribe?.(); window.removeEventListener("scummweb:dropbox-connection", start); window.removeEventListener("storage", start); };
  }, []);
  if (state?.phase === "waiting") return null;
  if (state?.phase === "reconnect") {
    return <aside className="dropbox-sync-warning" role="status">
      <button type="button" className="dropbox-reconnect" aria-haspopup="dialog" aria-controls="site-settings"
        onClick={event => event.currentTarget.dispatchEvent(new Event("scummweb:open-dropbox-settings", { bubbles: true }))}>
        <DropboxIcon />
        <span><strong>Reconnect Dropbox</strong>Sync your latest saves</span>
        <span className="dropbox-settings-link">Settings <ChevronRight size={18} aria-hidden="true" /></span>
      </button>
      <span className="dropbox-sync-message">Reconnect Dropbox in Settings to protect your latest saves.</span>
    </aside>;
  }
  return state?.activityWaiting ? <aside className="dropbox-sync-warning" role="status">
    <span className="dropbox-sync-message">Play activity is waiting to sync with Dropbox.</span>
  </aside> : null;
}

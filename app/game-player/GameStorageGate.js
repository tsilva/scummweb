"use client";

import { useEffect, useSyncExternalStore } from "react";
import { browserSaveStorageState, checkBrowserSaveStorage, subscribeBrowserSaveStorage } from "./browser-save-storage.mjs";
import { unsupportedBrowserMessage } from "./browser-playback.mjs";

const messages = {
  checking: "Checking save storage…",
  blocked: "This browser can’t store saved games. Allow site storage or use another browser.",
  full: "There isn’t enough space to store saved games. Free up space on your device and try again.",
  unavailable: "Couldn’t open save storage. Check your device’s available space and try again.",
};

function useSaveStorage() {
  return useSyncExternalStore(subscribeBrowserSaveStorage, browserSaveStorageState, () => "checking");
}

export function CheckBrowserSaveStorage() {
  useEffect(() => { void checkBrowserSaveStorage(); }, []);
  return null;
}

export function SaveStorageNotice({ messageId }) {
  const state = useSaveStorage();
  return <>
    <p className="playback-warning" id={messageId} role="status">
      <span className="playback-browser-warning">{unsupportedBrowserMessage}</span>
      <span className="playback-storage-warning">{messages[state] ?? messages.checking}</span>
    </p>
    {state in messages && state !== "checking" && (
      <button type="button" className="secondary-button" onClick={checkBrowserSaveStorage}>Check again</button>
    )}
  </>;
}

export default function GameStorageGate({ children, returnHref = "/" }) {
  const state = useSaveStorage();
  if (state === "ready") return children;
  return <div className="page-shell">
    <SaveStorageNotice />
    <a href={returnHref}>{returnHref === "/" ? "Return to library" : "Return to game"}</a>
  </div>;
}

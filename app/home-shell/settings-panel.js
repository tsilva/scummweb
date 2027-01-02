"use client";

import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { LoaderCircle, Settings, X } from "lucide-react";
import { loadSharedCatalog } from "./shared-catalog.mjs";

function SettingsSpinner({ className, size, children }) {
  return <span className={`settings-spinner ${className}`} role="status">
    <LoaderCircle size={size} aria-hidden="true" />
    <span>{children}</span>
  </span>;
}

export default function SettingsPanel({ catalog, catalogUrl, ...props }) {
  const dialog = useRef(null);
  const trigger = useRef(null);
  const working = useRef(false);
  const [destination, setDestination] = useState(null);
  const open = destination !== null;
  const [transfer, setTransfer] = useState(null);
  const [SettingsContent, setSettingsContent] = useState(null);
  const [loadFailed, setLoadFailed] = useState(false);

  useLayoutEffect(() => {
    if (!open) return;
    const panel = dialog.current;
    const button = trigger.current;
    const opener = destination.opener;
    const actions = button.parentElement;

    function alignCloseButton() {
      const { left, width } = button.getBoundingClientRect();
      const { top, height } = actions.getBoundingClientRect();
      // offsetLeft and offsetWidth use the drawer's resting position during its slide.
      panel.style.setProperty("--settings-close-center-right", `${panel.offsetLeft + panel.offsetWidth - left - width / 2}px`);
      panel.style.setProperty("--settings-close-center-top", `${top + height / 2}px`);
    }

    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    panel.showModal();
    alignCloseButton();
    window.addEventListener("resize", alignCloseButton);
    panel.querySelector(".settings-close")?.focus({ preventScroll: true });
    return () => {
      window.removeEventListener("resize", alignCloseButton);
      panel.close();
      document.body.style.overflow = overflow;
      (opener.isConnected ? opener : button).focus({ preventScroll: true });
    };
  }, [destination]);

  useLayoutEffect(() => {
    if (!destination?.dropbox || !SettingsContent) return;
    const row = dialog.current.querySelector(".dropbox-settings");
    const target = row.querySelector("[data-reconnect]:enabled") ?? row.querySelector("h3");
    target.focus();
  }, [destination, SettingsContent]);

  function showSettings(opener, dropbox = false) {
    setDestination({ opener, dropbox });
    if (SettingsContent) return;
    setLoadFailed(false);
    void Promise.all([
      import("./settings-content"),
      catalogUrl ? loadSharedCatalog(catalogUrl).then((data) => data.catalog) : catalog,
    ]).then(
      ([{ default: Content }, games]) => setSettingsContent({ Content, games }),
      () => setLoadFailed(true),
    );
  }

  const showDropbox = useEffectEvent(event => showSettings(event.target, true));
  useLayoutEffect(() => {
    window.addEventListener("scummweb:open-dropbox-settings", showDropbox);
    return () => window.removeEventListener("scummweb:open-dropbox-settings", showDropbox);
  }, []);

  function close() {
    if (!working.current) setDestination(null);
  }

  const loadingIndicator = <SettingsSpinner className="settings-loader" size={28}>Loading settings…</SettingsSpinner>;
  const Content = SettingsContent?.Content;

  return <>
    <button ref={trigger} type="button" className="nav-icon-link settings-trigger" aria-label="Settings" title="Settings" aria-haspopup="dialog" aria-expanded={open}
      aria-controls="site-settings" onClick={event => showSettings(event.currentTarget)}>
      <Settings className="icon" aria-hidden="true" />
    </button>
    <dialog ref={dialog} id="site-settings" className="settings-drawer" aria-labelledby="settings-title"
      onCancel={(event) => { event.preventDefault(); close(); }} onClick={(event) => { if (event.target === dialog.current) close(); }}>
      <div className="settings-content">
        <header className="settings-heading"><h2 id="settings-title">Settings</h2>
          <button type="button" className="settings-close" aria-label="Close settings" aria-disabled={Boolean(transfer) || undefined} onClick={close}><X size={24} /></button>
        </header>
        <div className="settings-body">
          {open && (Content
            ? <Content {...props} initialSection={destination.dropbox ? "saves" : ""}
              catalog={catalogUrl ? SettingsContent.games : catalog} working={working} transfer={transfer} setTransfer={setTransfer} />
            : loadFailed
              ? <p className="settings-status" role="alert">Could not load settings. Reload this page to try again.</p>
              : loadingIndicator)}
        </div>
      </div>
    </dialog>
  </>;
}

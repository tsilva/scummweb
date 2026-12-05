"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { readVersionSaveNamespace } from "../game-versions.mjs";
import { connectionKey } from "./client.mjs";
import { cloudSaveEvent, cloudSavePrefix, cloudSaveStatus } from "./local-cache.mjs";

const noConnection = () => null;
const noSubscription = () => () => {};

function readConnection() {
  if (navigator.onLine === false) return null;
  try {
    const stored = window.localStorage.getItem(connectionKey);
    const connection = JSON.parse(stored);
    return connection?.enabled && connection.accountId ? stored : null;
  } catch { return null; }
}

function subscribeConnection(notify) {
  function onStorage(event) {
    if (event.key === null || event.key === connectionKey) notify();
  }
  window.addEventListener("storage", onStorage);
  window.addEventListener("scummweb:dropbox-connection", notify);
  window.addEventListener("online", notify);
  window.addEventListener("offline", notify);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener("scummweb:dropbox-connection", notify);
    window.removeEventListener("online", notify);
    window.removeEventListener("offline", notify);
  };
}

export default function useFeaturedSaveCheck(game, enabled) {
  const connection = useSyncExternalStore(enabled ? subscribeConnection : noSubscription, enabled ? readConnection : noConnection, noConnection);
  const destination = connection && (game.saveVersionId
    ? game.saveNamespace || readVersionSaveNamespace(game.saveVersionId)
    : game.target && `catalog:${game.target}`);
  const key = destination ? JSON.stringify([connection, destination]) : null;
  const [checked, setChecked] = useState(null);

  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    let checking = false;
    let started = false;
    let lastRestore;

    function pendingRestore() {
      const current = cloudSaveStatus(destination);
      return current?.needsRestore ? current.hash : null;
    }

    async function prepare() {
      if (checking || document.hidden || controller.signal.aborted) return;
      checking = true;
      started = true;
      setChecked(null);
      try {
        const { syncDropbox } = await import("./runtime.mjs");
        await syncDropbox({ beforeLaunch: true, launchDestinationKey: destination, featured: true, signal: controller.signal });
      } catch {
        // The play route can retry or use an intact local save after a sync failure.
      } finally {
        checking = false;
        lastRestore = pendingRestore();
        if (!controller.signal.aborted) setChecked(key);
      }
    }

    function cloudChanged() {
      const current = pendingRestore();
      if (current && current !== lastRestore) void prepare();
      lastRestore = current;
    }
    function onStorage(event) {
      if (event.key === null || event.key === cloudSavePrefix + destination) cloudChanged();
    }
    function onVisibilityChange() {
      if (!document.hidden && (!started || pendingRestore() !== lastRestore)) void prepare();
    }
    window.addEventListener(cloudSaveEvent, cloudChanged);
    window.addEventListener("storage", onStorage);
    document.addEventListener("visibilitychange", onVisibilityChange);
    void prepare();
    return () => {
      controller.abort();
      window.removeEventListener(cloudSaveEvent, cloudChanged);
      window.removeEventListener("storage", onStorage);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [destination, key]);

  return Boolean(key && checked !== key);
}

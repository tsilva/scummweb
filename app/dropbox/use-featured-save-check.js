"use client";

import { useEffect, useSyncExternalStore } from "react";
import { readVersionSaveNamespace } from "../game-versions.mjs";
import { connectionKey } from "./client.mjs";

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

  useEffect(() => {
    if (!destination) return;
    const controller = new AbortController();
    function discover() {
      if (document.hidden || controller.signal.aborted) return;
      document.removeEventListener("visibilitychange", discover);
      // A featured card verifies cloud metadata. Only a play route restores
      // save files into the working library.
      void import("./runtime.mjs").then(({ syncDropbox }) => syncDropbox({
        beforeLaunch: true, launchDestinationKey: destination, featured: true, signal: controller.signal,
      })).catch(() => {});
    }
    document.addEventListener("visibilitychange", discover);
    discover();
    return () => {
      controller.abort();
      document.removeEventListener("visibilitychange", discover);
    };
  }, [connection, destination]);
}

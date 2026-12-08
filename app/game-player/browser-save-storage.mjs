import { probeSaveStorage } from "../../web-shell/save-storage.mjs";

const storageEvent = "scummweb:save-storage-check";
let pending;

export function browserSaveStorageState() {
  const { dataset } = document.documentElement;
  return dataset.playback === "supported" ? dataset.saveStorage : "unsupported";
}

export function subscribeBrowserSaveStorage(listener) {
  window.addEventListener(storageEvent, listener);
  return () => window.removeEventListener(storageEvent, listener);
}

function update(state) {
  document.documentElement.dataset.saveStorage = state;
  window.dispatchEvent(new Event(storageEvent));
}

export function checkBrowserSaveStorage() {
  const state = browserSaveStorageState();
  if (state === "ready" || state === "unsupported" || pending) return pending;
  update("checking");
  pending = (async () => {
    let timer;
    try {
      if (typeof globalThis.indexedDB?.open !== "function" || typeof navigator.locks?.request !== "function") {
        return update("blocked");
      }
      await Promise.race([probeSaveStorage(), new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Save storage check timed out.")), 8000);
      })]);
      update("ready");
    } catch (error) {
      if (error?.name === "SecurityError" || error?.name === "NotAllowedError") update("blocked");
      else if (error?.name === "QuotaExceededError") update("full");
      else update("unavailable");
    } finally {
      clearTimeout(timer);
    }
  })().finally(() => { pending = undefined; });
  return pending;
}

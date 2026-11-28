"use client";

import { useEffect, useState } from "react";
import { GAME_LOADING_STATUS } from "../game-loading-status.mjs";

const GAME_MENU_REVEAL_DELAY_MS = 2500;
const BOOT_ERROR_STATUS = "Could not start this game. Select Exit game and try again.";
const BOOT_FAILURE_PATTERNS = [
  /Game data path does not exist/i,
  /Couldn't identify game/i,
  /No game data was found/i,
  /TypeError/i,
  /ReferenceError/i,
  /abort\(/i,
];

function normalizeShellStatusText(value) {
  if (typeof value !== "string") {
    return "";
  }

  return value.replace(/⚡️?$/u, "").trim();
}

export function useBootState({
  frameRef,
  frameSrc,
  readySignal,
  skipIntro,
  skipIntroConsumed,
}) {
  const [bootError, setBootError] = useState("");
  const hasBootCompleted = Boolean(readySignal);
  const [hasBootPresentationCompleted, setHasBootPresentationCompleted] = useState(false);
  const [hasSkipIntroBeenDismissed, setHasSkipIntroBeenDismissed] = useState(false);
  const hasBootFailed = Boolean(bootError);

  useEffect(() => {
    setHasBootPresentationCompleted(false);
    setHasSkipIntroBeenDismissed(false);
  }, [frameSrc, skipIntro, skipIntroConsumed]);

  useEffect(() => {
    if (!hasBootCompleted || hasBootFailed) {
      setHasBootPresentationCompleted(false);
      return;
    }

    const revealTimer = window.setTimeout(() => setHasBootPresentationCompleted(true), GAME_MENU_REVEAL_DELAY_MS);

    return () => {
      window.clearTimeout(revealTimer);
    };
  }, [frameSrc, hasBootCompleted, hasBootFailed]);

  useEffect(() => {
    setBootError("");
    if (readySignal) return;

    let pollTimer = 0;
    let cancelled = false;

    function syncBootState() {
      if (cancelled) {
        return;
      }

      const iframe = frameRef.current;

      if (!iframe) {
        return;
      }

      try {
        const frameDocument = iframe.contentDocument;
        const statusElement = frameDocument?.getElementById("status");
        const outputElement = frameDocument?.getElementById("output");
        const shellStatusText = normalizeShellStatusText(statusElement?.textContent);
        const outputValue =
          outputElement && typeof outputElement === "object" && "value" in outputElement
            ? outputElement.value || ""
            : "";
        if (statusElement?.classList.contains("error") || /Exception thrown/i.test(shellStatusText)) {
          setBootError(shellStatusText || BOOT_ERROR_STATUS);
        } else if (BOOT_FAILURE_PATTERNS.some((pattern) => pattern.test(outputValue))) {
          setBootError((current) => current || BOOT_ERROR_STATUS);
        }
      } catch {}

      pollTimer = window.setTimeout(syncBootState, 120);
    }

    syncBootState();

    return () => {
      cancelled = true;

      if (pollTimer) {
        window.clearTimeout(pollTimer);
      }
    };
  }, [frameRef, frameSrc, readySignal]);

  function dismissSkipIntroButton() {
    setHasSkipIntroBeenDismissed(true);
  }

  const showSkipIntroButton =
    hasBootCompleted &&
    Boolean(skipIntro) &&
    !skipIntroConsumed &&
    !hasBootFailed &&
    !hasSkipIntroBeenDismissed;

  return {
    bootStatusText: bootError || GAME_LOADING_STATUS,
    dismissSkipIntroButton,
    hasBootCompleted,
    hasBootFailed,
    hasBootPresentationCompleted,
    showSkipIntroButton,
  };
}

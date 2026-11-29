"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { usePathname } from "next/navigation";
import { GAME_LOADING_STATUS } from "../game-loading-status.mjs";
import GameBootOverlay from "./GameBootOverlay";
import GameExitButton from "./GameExitButton";
import { buildGameExitHref } from "../home-shell/hero-selection.mjs";

const LaunchFeedbackContext = createContext(null);

export default function useLaunchFeedback() {
  return useContext(LaunchFeedbackContext);
}

export function LaunchFeedbackProvider({ children }) {
  const [launch, setLaunch] = useState(null);
  const active = useRef(null);
  const pathname = usePathname();

  function dismiss() {
    active.current?.abort();
    active.current = null;
    setLaunch(null);
  }

  useLayoutEffect(() => () => {
    // Loading feedback is transient, even when navigation preserves the hero.
    // Clear its body portal before leaving or hiding the originating route.
    dismiss();
  }, [pathname]);

  useEffect(() => {
    // A document restored from the back/forward cache can retain a pending launch.
    const reset = (event) => { if (event.persisted) dismiss(); };
    window.addEventListener("pageshow", reset);
    return () => window.removeEventListener("pageshow", reset);
  }, []);

  const show = useCallback((game) => {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    // Commit before requesting fullscreen or starting route/file preparation.
    flushSync(() => setLaunch({ game }));

    function showDetail(detail, failed) {
      if (controller.signal.aborted) return;
      setLaunch((current) => current?.failed ? current : { game, detail, failed });
    }

    return {
      signal: controller.signal,
      onDelay: (message) => showDetail(message, false),
      onError: (message) => showDetail(message, true),
    };
  }, []);

  return <LaunchFeedbackContext value={show}>
    {children}
    {launch && createPortal(
      <div className="game-launch-feedback">
        <GameBootOverlay game={launch.game} bootStatusText={GAME_LOADING_STATUS} bootStatusDetail={launch.detail}
          hasBootFailed={launch.failed} showBootOverlay />
        <div className="game-route-controls">
          <div className="game-route-control-group is-left">
            <GameExitButton href={buildGameExitHref(launch.game)} onClick={dismiss} />
          </div>
        </div>
      </div>,
      document.body,
    )}
  </LaunchFeedbackContext>;
}

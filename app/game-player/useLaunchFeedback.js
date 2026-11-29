"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { usePathname } from "next/navigation";
import GameBootOverlay from "./GameBootOverlay";
import GameExitButton from "./GameExitButton";
import { buildGameExitHref } from "../home-shell/hero-selection.mjs";

export default function useLaunchFeedback({ showBundledTags = true } = {}) {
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

  return {
    show(nextGame) {
      active.current?.abort();
      const controller = new AbortController();
      active.current = controller;
      // Commit before requesting fullscreen or starting route/file preparation.
      flushSync(() => setLaunch({ game: nextGame }));
      return {
        signal: controller.signal,
        onDelay(message) {
          if (!controller.signal.aborted) setLaunch({ game: nextGame, detail: message });
        },
      };
    },
    dismiss,
    overlay: launch ? createPortal(
      <div className="game-launch-feedback">
        <GameBootOverlay game={launch.game} bootStatusText="Loading game…" bootStatusDetail={launch.detail}
          showBootOverlay showBundledTags={showBundledTags} />
        <div className="game-route-controls">
          <div className="game-route-control-group is-left">
            <GameExitButton href={buildGameExitHref(launch.game)} onClick={dismiss} />
          </div>
        </div>
      </div>,
      document.body,
    ) : null,
  };
}

"use client";

import { useRouter } from "next/navigation";
import { beginGameLaunch } from "./game-player/immersive-mode.mjs";
import useLaunchFeedback from "./game-player/useLaunchFeedback";
import useBrowserSave from "./use-browser-save";
import useSaveLaunchBlock from "./use-save-launch-block";
import { cancelBrowserSaveQueries } from "./browser-saves.mjs";
import useCloudSave from "./dropbox/use-cloud-save";
import useFeaturedSaveCheck from "./dropbox/use-featured-save-check";
import { SAVE_LOADING_STATUS } from "./game-loading-status.mjs";

export default function LaunchButton({ game: bundledGame, version, entryPoint, onLaunch, browseHref, primaryOnly = false,
  helpId, includedEdition = false, prepareSaves = false }) {
  const router = useRouter();
  const game = version?.game ?? bundledGame;
  const unavailable = !version && game.importRequired;
  const needsAccess = version?.action.needsAccess;
  const canPlay = !unavailable && !version?.locate && !needsAccess;
  const showLaunchFeedback = useLaunchFeedback();
  const slot = useBrowserSave(game, !unavailable);
  const cloudSave = useCloudSave(game);
  const canContinue = canPlay && (slot != null || cloudSave);
  const savesLocked = useSaveLaunchBlock(game, canPlay);
  const needsCloudRestore = useFeaturedSaveCheck(game, canPlay && prepareSaves);
  const checkingSaves = slot == null && needsCloudRestore;
  const updating = savesLocked || checkingSaves;
  const query = [entryPoint && `launch_from=${entryPoint}`, includedEdition && "edition=included"].filter(Boolean).join("&");
  const separator = game.playHref?.includes("?") ? "&" : "?";
  const href = query ? `${game.playHref}${separator}${query}` : game.playHref;

  function beginLaunch() {
    const launch = canPlay ? showLaunchFeedback(game) : undefined;
    cancelBrowserSaveQueries();
    onLaunch?.();
    if (canPlay) beginGameLaunch();
    return launch;
  }

  function launchBundled(event) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (updating) return;
    beginLaunch();
    router.push(event.currentTarget.getAttribute("href"));
  }

  function launchSource(action) {
    if (updating) return;
    const launch = beginLaunch();
    const fail = (error) => launch?.onError(error?.message || "Could not start this game. Select Exit game and try again.");
    try {
      return Promise.resolve(action(launch)).then((navigated) => {
        if (!navigated) fail();
      }, fail);
    } catch (error) {
      if (!launch) throw error;
      fail(error);
    }
  }

  const label = canContinue ? "Continue" : "Play";
  const primary = version ? <button type="button" className="launch-button" disabled={version.action.disabled}
    aria-describedby={needsAccess ? helpId : undefined}
    onClick={() => { void launchSource(canContinue ? version.action.onContinue : version.action.onClick); }}>
    {version.locate ? version.locateLabel : needsAccess ? "Allow file access" : label}
  </button> : unavailable ? <button type="button" className="launch-button game-unavailable" disabled>Game not included</button>
    : <a className="launch-button" href={canContinue ? `${href}#continue` : href} onClick={launchBundled}>{label}</a>;

  return <>
    {updating ? <button type="button" className="launch-button launch-button-pending"
      disabled aria-busy="true" aria-label={checkingSaves ? undefined : "Updating saved games"}>
      {checkingSaves ? SAVE_LOADING_STATUS : "Updating…"}
    </button> : primary}
    {canContinue && !primaryOnly && (version
      ? <button type="button" className="secondary-button start-fresh-button" disabled={updating || version.action.disabled}
        onClick={() => { void launchSource(version.action.onClick); }}>Start from beginning</button>
      : <a className="secondary-button start-fresh-button" href={updating ? undefined : href}
        aria-disabled={updating || undefined} onClick={launchBundled}>Start from beginning</a>)}
    {!canContinue && browseHref && (version || unavailable || !primaryOnly)
      && <a className="secondary-button browse-games-button" href={browseHref}>Browse Games</a>}
  </>;
}

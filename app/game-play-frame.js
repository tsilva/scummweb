"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import dynamic from "next/dynamic";
import { ArchivePlayer, RemoteArchivePlayer } from "./archive-play-frame";
import GameBootOverlay from "./game-player/GameBootOverlay";
import { unsupportedBrowserMessage } from "./game-player/browser-playback.mjs";
import { checkGameSource, readGameSources } from "./game-sources.mjs";
import { getMatchingGameSources, getSourceGamePresentation, prepareGameSourcePlayer } from "./game-play-source.mjs";
import { chooseGameVersion, getGameFamilyKey, getVersionMetadata, readChosenVersion } from "./game-versions.mjs";
import { createSelectedGameArchiveLoader, getSelectedGamePresentation } from "./local-game-archive.mjs";
import { getRecognizedGames } from "./recognized-games.mjs";
import { withGameTelemetry } from "./game-player/telemetry.mjs";
import { loadArtworkStorage } from "../lib/artwork-storage.mjs";
import { loadSharedCatalog } from "./home-shell/shared-catalog.mjs";

const SourceLibrary = dynamic(() => import("./home-shell/source-library"));

function subscribeToHash(onChange) {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
}
function readGameZip() {
  return new URLSearchParams(window.location.hash.slice(1)).get("zip");
}
const serverGameZip = () => undefined;

export default function GamePlayFrame({ game, catalogUrl, artwork, officialUrl, children }) {
  const [selection, setSelection] = useState(null);
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const zip = useSyncExternalStore(subscribeToHash, readGameZip, serverGameZip);

  useEffect(() => {
    if (zip === undefined || document.documentElement.getAttribute("data-playback") !== "supported") return;
    const controller = new AbortController();
    const select = (value) => setSelection({ ...value, zip });
    if (zip === null && !game.importRequired && new URLSearchParams(window.location.search).get("edition") === "included") {
      select({ bundled: true });
      return () => controller.abort();
    }
    const pending = getSelectedGamePresentation();
    if (pending && getGameFamilyKey(pending) === getGameFamilyKey(game)) {
      select({ game: pending, loadArchive: createSelectedGameArchiveLoader() });
      return () => controller.abort();
    }
    let catalog;
    async function restore() {
      const remembered = readChosenVersion(getGameFamilyKey(game));
      if (zip === null && !game.importRequired && !remembered?.startsWith("source:")) return select({ bundled: true });
      ({ playerCatalog: catalog } = await loadSharedCatalog(catalogUrl));
      if (controller.signal.aborted) return;
      if (zip !== null) return select({ remote: true, catalog });
      const sources = getMatchingGameSources(game, await readGameSources(catalog, officialUrl), catalog);
      if (sources.length) await loadArtworkStorage().catch(() => {});
      if (controller.signal.aborted) return;
      const recognizedGames = sources.length ? getRecognizedGames(catalog) : catalog;
      const versions = await Promise.all(sources.map(async (source) => {
        const presentation = getSourceGamePresentation(source, catalog, recognizedGames);
        let validatedFile;
        const status = await checkGameSource(source, { onFile: (file) => { validatedFile = file; } });
        return {
          key: `source:${source.id}`, source, status, validatedFile,
          game: { ...presentation, ...getVersionMetadata(presentation, source.name, source.archiveFiles) },
        };
      }));
      if (!game.importRequired) {
        versions.unshift({ key: `catalog:${game.target}`, game: { ...game, ...getVersionMetadata(game) } });
      }
      const version = chooseGameVersion(versions, remembered);
      if (controller.signal.aborted) return;
      if (!version?.source) return select(game.importRequired ? { missing: true, catalog } : { bundled: true });
      if (version.status !== "available") return select({ missing: true, catalog });
      const archive = await prepareGameSourcePlayer(version.source, version.game, { validatedFile: version.validatedFile });
      if (!controller.signal.aborted) select(archive);
    }
    restore().catch(() => {
      if (controller.signal.aborted) return;
      if (!catalog) return select({ catalogUnavailable: true });
      select(game.importRequired ? { missing: true, catalog } : { bundled: true });
    });
    return () => controller.abort();
  }, [game, catalogAttempt, catalogUrl, officialUrl, zip]);

  function playArchive(selectedGame, resume) {
    if (getGameFamilyKey(selectedGame) !== getGameFamilyKey(game)) return false;
    const destination = `${game.playHref}${resume ? "#continue" : ""}`;
    window.history.replaceState(null, "", withGameTelemetry(destination, window.location.href));
    setSelection({ game: selectedGame, loadArchive: createSelectedGameArchiveLoader(), zip: null });
    return true;
  }

  if (!selection || selection.zip !== zip) {
    return (
      <>
        <div className="game-route-shell playback-supported" role="status" aria-busy="true">
          <GameBootOverlay game={game} bootStatusText="Loading game…" showBootOverlay />
        </div>
        <div className="page-shell playback-unsupported">
          <p className="playback-warning" role="status">{unsupportedBrowserMessage}</p>
          <a href={game.href}>Return to game</a>
        </div>
      </>
    );
  }
  if (selection.catalogUnavailable) return <div className="page-shell">
    <p role="alert">Could not load the game catalog.</p>
    <button type="button" className="secondary-button" onClick={() => {
      setSelection(null);
      setCatalogAttempt((attempt) => attempt + 1);
    }}>Try again</button>
    <a href={game.href}>Return to game</a>
  </div>;
  if (selection.remote) return <RemoteArchivePlayer key={zip} zip={zip} catalog={selection.catalog} />;
  if (selection.bundled) return children;
  if (selection.missing) return <div className="page-shell">
    <a href={game.href}>Return to {game.displayTitle}</a>
    <SourceLibrary catalog={selection.catalog} artwork={artwork} featuredGame={game} isHomePage={false} officialUrl={officialUrl}
      libraryHeading="Game Library" onPlayArchive={playArchive} playerRoute />
  </div>;
  return <ArchivePlayer game={selection.game} loadArchive={selection.loadArchive} />;
}

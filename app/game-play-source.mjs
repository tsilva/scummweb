import { getGamePresentation, getImportedGamePresentation } from "./game-presentation.js";
import { getGameFamilyKey, getVersionSaveNamespace } from "./game-versions.mjs";
import { readRemoteGameArchive } from "./game-bucket.mjs";
import { checkGameSource, isLocalArchiveSource } from "./game-sources.mjs";
import { openLocalGameArchive } from "./local-game-archive.mjs";

function archiveFileChanged(error) {
  for (let cause = error; cause; cause = cause.cause) {
    if (cause.name === "NotReadableError" || cause.name === "NotFoundError") return true;
  }
  return false;
}

export function getGamePlayHref(game, recognizedGames = []) {
  const family = game && getGameFamilyKey(game);
  const route = family && recognizedGames.find((entry) => getGameFamilyKey(entry) === family);
  return route?.playHref || game?.playHref || (game?.slug ? `/${encodeURIComponent(game.slug)}/play` : "/local/play");
}

// Share identity and route matching between library launches and reopened players.
export function getSourceGamePresentation(source, catalog, recognizedGames) {
  const knownGame = catalog.find(({ target }) => target === source.target)
    ?? getImportedGamePresentation(/\.(zip|iso)$/i.test(source.name) ? source.name : source.name + ".zip");
  const title = knownGame?.displayTitle ?? source.name.replace(/\.(zip|iso)$/i, "");
  const presentation = knownGame ?? getGamePresentation({ displayTitle: title }, {
    summary: "Play this game from your library.", badge: "Library game",
  });
  const family = getGameFamilyKey(presentation);
  const route = family && recognizedGames.find((game) => getGameFamilyKey(game) === family);
  return {
    ...presentation,
    ...(route?.summary && { summary: route.summary, mobileSummary: route.mobileSummary }),
    href: route?.href, slug: route?.slug, playHref: route?.playHref,
    saveVersionId: source.id, skipIntro: null,
  };
}

export function getMatchingGameSources(game, sources, catalog) {
  const family = getGameFamilyKey(game);
  if (!family) return [];
  return sources.filter((source) => getGameFamilyKey(getSourceGamePresentation(source, catalog, [game])) === family);
}

export async function prepareGameSourcePlayer(source, game, { legacySaves = false, validatedFile } = {}) {
  const presentation = { ...game,
    recentGameId: `source:${source.id}`, saveVersionId: legacySaves ? undefined : source.id,
    saveNamespace: legacySaves ? undefined : await getVersionSaveNamespace(source.id), skipIntro: null,
    ...(source.url && { cachedArchiveUrl: source.url }) };
  return {
    game: presentation,
    loadArchive: async (signal, onProgress) => {
      signal.throwIfAborted();
      if (source.url) return readRemoteGameArchive(source.url, { signal, onProgress });
      // Library launches have already checked the file while the launch controls are visible.
      if (validatedFile) {
        try {
          return await openLocalGameArchive(validatedFile, signal, onProgress);
        } catch (error) {
          signal.throwIfAborted();
          // Chrome invalidates a File snapshot if its contents change on disk.
          if (!source.handle || !archiveFileChanged(error)) throw error;
        }
      }
      if (!isLocalArchiveSource(source) || !source.handle) throw new Error("Locate the game ZIP or ISO to play again.");
      let file;
      const status = await checkGameSource(source, {
        signal,
        sharedRead: { refresh: true },
        onFile: (openedFile) => { file = openedFile; },
      });
      signal.throwIfAborted();
      if (status === "permission") throw new Error("Allow file access to play this game.");
      if (status !== "available") throw new Error("Could not open the game file. Locate the file to reconnect it.");
      validatedFile = file;
      return openLocalGameArchive(file, signal, onProgress);
    },
  };
}

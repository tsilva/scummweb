export const maxArchiveSize = 128 * 1024 * 1024;
export const maxExpandedSize = 256 * 1024 * 1024;
export const maxLocalGameSize = 4 * 1024 * 1024 * 1024;
export const maxGameEntries = 8192;

export class ArchiveError extends Error {}

// Hand the archive loader to the player route through this tab's memory.
let selectedArchive;

export function selectGameArchive(loadArchive, game) {
  selectedArchive = { loadArchive, game };
}

export function getSelectedGamePresentation() {
  return selectedArchive?.game ?? null;
}

export function createSelectedGameArchiveLoader() {
  let loadArchive;
  return async (signal, onProgress) => {
    // Let React cancel any superseded effect before taking the selection.
    await Promise.resolve();
    signal.throwIfAborted();
    if (!loadArchive) {
      loadArchive = selectedArchive?.loadArchive;
      selectedArchive = undefined;
      if (!loadArchive) throw new ArchiveError("Choose a game from the Library to play it here.");
    }
    return loadArchive(signal, onProgress);
  };
}

export function validateGameZip(file, archiveLimit = maxArchiveSize) {
  if (!file.name.toLowerCase().endsWith(".zip")) {
    throw new ArchiveError("Choose a ZIP containing one ScummVM game.");
  }
  if (file.size > archiveLimit) {
    throw new ArchiveError(`Choose a ZIP of ${archiveLimit / (1024 * 1024)} MiB or less.`);
  }
}

export function localGameArchiveKind(file) {
  return /\.iso$/i.test(file.name) ? "iso" : "zip";
}

export function validateLocalGameArchive(file, archiveLimit = maxLocalGameSize) {
  if (!/\.(zip|iso)$/i.test(file.name)) {
    throw new ArchiveError("Choose a ZIP or ISO containing one ScummVM game.");
  }
  if (file.size > archiveLimit) {
    throw new ArchiveError(`Choose a ZIP or ISO of ${archiveLimit / (1024 * 1024)} MiB or less.`);
  }
}

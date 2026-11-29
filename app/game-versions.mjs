const platformNames = { pc: "DOS", dos: "DOS", amiga: "Amiga", windows: "Windows", win: "Windows",
  mac: "Macintosh", macintosh: "Macintosh", atarist: "Atari ST", apple2: "Apple II", linux: "Linux",
  c64: "Commodore 64" };
const languageNames = { en: "English", de: "German", fr: "French", es: "Spanish", it: "Italian",
  pt: "Portuguese", pl: "Polish", ru: "Russian", nl: "Dutch", ja: "Japanese" };
const graphicsQuality = new Map([
  ["SVGA", 4], ["VGA", 3], ["EGA", 2], ["CGA", 1], ["Hercules", 1], ["High Res", 4], ["Low Res", 1],
]);

function knownValue(value) {
  if (typeof value !== "string") return;
  const text = value.trim();
  return text && !/^(?:unknown|unspecified|undefined|n\/?a|none|und|unk|-|latest(?: version)?)$/i.test(text) ? text : undefined;
}

function readPlatform(text) {
  return [["Atari ST", /\batari\s*st\b/i], ["Apple II", /\bapple\s*(?:ii|2)\b/i],
    ["Commodore 64", /\b(?:commodore\s*64|c64)\b/i],
    ["Amiga", /\bamiga\b/i], ["Windows", /\bwindows?\b/i], ["Linux", /\blinux\b/i],
    ["Macintosh", /\bmac(?:intosh)?\b/i], ["DOS", /\bdos\b/i]]
    .filter(([, pattern]) => pattern.test(text)).map(([name]) => name).join(" / ") || undefined;
}

function readLanguage(text) {
  if (/multi[ -]?(?:language|lingual)/i.test(text)) return "Multilingual";
  return Object.entries(languageNames).find(([code, name]) =>
    new RegExp(`\\b(?:${name}|${code})\\b`, "i").test(text))?.[1];
}

function readMedia(text) {
  const media = text.match(/(?:^|[^.\w])(?:(\d+)\s*)?(CD|DVD|Floppy|Blu-ray)\b/i);
  if (!media) return;
  const name = { cd: "CD", dvd: "DVD", floppy: "Floppy", "blu-ray": "Blu-ray" }[media[2].toLowerCase()];
  return `${media[1] || ""}${name}`;
}

function readGraphics(text) {
  for (const value of graphicsQuality.keys()) {
    if (new RegExp(`\\b${value.replace(" ", "[ -]?")}\\b`, "i").test(text)) return value;
  }
}

function readRevision(text) {
  return text.match(/\bv\d+(?:\.\d+)*[a-z]?(?:[-+][a-z0-9.]+)?\b/i)?.[0].replace(/^v/i, "v");
}

function getSkyCdRevision(game, files) {
  if ((game.familyId || `${game.engineId}:${game.gameId || game.target}`) !== "sky:sky") return;
  // ScummVM's engines/sky/detection.cpp identifies these CD revisions by
  // index entry count and data size. sky.dnr has a 4-byte header + 8 bytes/entry.
  const signatures = [
    [5099 * 8 + 4, 72429382, "v0.0368"],
    [5097 * 8 + 4, 72395713, "v0.0372"],
    [5097 * 8 + 4, 73123264, "v0.0372"],
  ];
  const entries = new Map(files.map(([path, size]) => [path.replaceAll("\\", "/").toLowerCase(), size]));
  const indexes = [...entries].filter(([path]) => /(?:^|\/)sky\.dnr$/.test(path));
  if (indexes.length !== 1) return;
  const [indexPath, indexSize] = indexes[0];
  const dataSize = entries.get(indexPath.replace(/sky\.dnr$/, "sky.dsk"));
  return signatures.find(([dnr, dsk]) => dnr === indexSize && dsk === dataSize)?.[2];
}

function isGob3DosCd(game, files) {
  if (game.engineId !== "gob" || (game.gameId || game.target) !== "gob3" || isDemoGame(game)) return false;
  const indexes = files.filter(([path]) => /(?:^|[\\/])intro\.stk$/i.test(path));
  // These INTRO.STK sizes identify CD v1.02 in the pinned Gob detector.
  return indexes.length === 1 && [612482, 616220, 619825].includes(indexes[0][1]);
}

export function getVersionMetadata(game, name = "", archiveFiles = []) {
  // Only parenthesized title/filename metadata is parsed: title words are not
  // evidence of a language or edition. Legacy edition/extra fields are fallbacks.
  const labels = [...(name || game.title || "").matchAll(/\(([^()]*)\)/g)].map(([, label]) => label).join(" ");
  const fallback = [knownValue(game.edition), knownValue(game.extra)].filter(Boolean).join(" ");
  const rawPlatform = knownValue(game.platform);
  const rawLanguage = knownValue(game.language);
  const rawRevision = knownValue(game.revision);
  const gob3Cd = isGob3DosCd(game, archiveFiles || []);
  const revision = getSkyCdRevision(game, archiveFiles || []) || (gob3Cd ? "v1.02" : undefined);
  return {
    ...(gob3Cd && { extra: "CD v1.02" }),
    language: readLanguage(labels) || (rawLanguage && (languageNames[rawLanguage.toLowerCase()]
      || readLanguage(rawLanguage) || rawLanguage)) || readLanguage(fallback),
    platform: revision ? "DOS" : readPlatform(labels)
      || (rawPlatform && (platformNames[rawPlatform.toLowerCase()] || readPlatform(rawPlatform) || rawPlatform))
      || readPlatform(fallback),
    media: revision ? "CD" : readMedia(knownValue(game.media) || "") || readMedia(labels) || readMedia(fallback),
    graphics: revision ? "VGA" : readGraphics(knownValue(game.graphics) || "") || readGraphics(labels) || readGraphics(fallback),
    revision: revision || (rawRevision && readRevision(/^\d/.test(rawRevision) ? `v${rawRevision}` : rawRevision))
      || readRevision(labels) || readRevision(fallback),
  };
}

export function formatVersionLabel(game, { showGraphics = false, showRevision = true } = {}) {
  return [game.language, game.platform, game.media, showGraphics && game.graphics, showRevision && game.revision]
    .map(knownValue).filter(Boolean).join(" · ");
}

export function isDemoGame(game) {
  return /\(Demo\)$/i.test(game.displayTitle) || /\bdemo\b/i.test(game.extra || "");
}

export function getGameFamilyKey(game) {
  const identity = game.familyId || (game.engineId && (game.gameId || game.target)
    ? `${game.engineId}:${game.gameId || game.target}` : null);
  if (!identity) return null;
  return `${identity}:${isDemoGame(game) ? "demo" : "full"}`;
}

export function catalogGameEntries(catalog) {
  return catalog.map((game) => ({ key: `catalog:${game.target}`, game, title: game.displayTitle }));
}

function isIncluded({ source, game }) {
  return !source && !game.importRequired;
}

function compareGameVersions(a, b, language = "") {
  const discEdition = (media) => /(?:CD|DVD|Blu-ray)$/.test(media || "");
  const matchesLanguage = ({ game }) => game.language?.toLowerCase() === language;
  return (graphicsQuality.get(b.game.graphics) ?? 0) - (graphicsQuality.get(a.game.graphics) ?? 0)
    || Number(discEdition(b.game.media)) - Number(discEdition(a.game.media))
    || (b.game.revision || "").localeCompare(a.game.revision || "", "en", { numeric: true, sensitivity: "base" })
    || Number(isIncluded(b)) - Number(isIncluded(a))
    || Number(matchesLanguage(b)) - Number(matchesLanguage(a));
}

export function groupGameVersions(items) {
  const groups = new Map();
  for (const item of items) {
    const key = getGameFamilyKey(item.game) || item.key;
    const metadata = getVersionMetadata(item.game, item.source?.name, item.archiveFiles ?? item.source?.archiveFiles);
    const version = { ...item, game: { ...item.game, ...metadata } };
    let group = groups.get(key);
    if (!group) {
      group = { ...item, key, versions: [], dialogId: item.source
        ? `library-${encodeURIComponent(key)}` : `game-${item.game.slug || item.game.target}` };
      groups.set(key, group);
    }
    group.versions.push(version);
  }
  for (const group of groups.values()) {
    group.versions.sort(compareGameVersions);
    // Compare graphics within a platform; an Amiga/DOS choice needs no VGA tag.
    const graphicsByPlatform = new Map();
    for (const { game } of group.versions) {
      if (!game.graphics) continue;
      if (!graphicsByPlatform.has(game.platform)) graphicsByPlatform.set(game.platform, new Set());
      graphicsByPlatform.get(game.platform).add(game.graphics);
    }
    const copiesByLabel = new Map();
    const labels = group.versions.map(({ game }) => {
      const label = formatVersionLabel(game, {
        showGraphics: graphicsByPlatform.get(game.platform)?.size > 1,
      });
      if (label) {
        const copies = copiesByLabel.get(label);
        if (copies) copies.total += 1;
        else copiesByLabel.set(label, { total: 1, numbered: 0 });
      }
      return label;
    });
    group.versions = group.versions.map((version, index) => {
      const label = labels[index];
      const copies = copiesByLabel.get(label);
      let versionLabel = label || `Version ${index + 1}`;
      if (copies?.total > 1) {
        copies.numbered += 1;
        versionLabel = `${label} · Copy ${copies.numbered}`;
      }
      return { ...version,
        game: {
          ...version.game,
          summary: group.game.summary,
          mobileSummary: group.game.mobileSummary,
          ...(!version.game.importRequired && { badge: label || null, mobileBadge: label || null }),
        },
        label: versionLabel,
      };
    });
  }
  return [...groups.values()];
}

export function chooseGameVersion(versions, remembered, language = "", { allowUnchecked = false } = {}) {
  const unchecked = allowUnchecked && versions.find(({ key, status }) =>
    key === remembered && ["unchecked", "delayed"].includes(status));
  if (unchecked) return unchecked;
  const available = versions.filter((version) => isIncluded(version)
    || (version.source && ["available", "session"].includes(version.status)));
  const choices = available.length ? available : versions;
  const selected = choices.find(({ key }) => key === remembered);
  if (selected) return selected;
  const languageKey = language.toLowerCase();
  return [...choices].sort((a, b) => compareGameVersions(a, b, languageKey))[0];
}

export function readChosenVersion(groupKey) {
  try { return window.localStorage.getItem(`scummweb.version:${groupKey}`); } catch { return null; }
}

export function readPreferredGameVersion(versions, groupKey, options) {
  const language = new Intl.DisplayNames(["en"], { type: "language" }).of(navigator.language.split("-")[0]);
  return chooseGameVersion(versions, readChosenVersion(groupKey), language, options);
}

export const chosenGameVersionUpdatedEvent = "scummweb:game-version-updated";

export function rememberGameVersion(groupKey, versionKey) {
  try {
    if (readChosenVersion(groupKey) === versionKey) return;
    window.localStorage.setItem(`scummweb.version:${groupKey}`, versionKey);
    window.dispatchEvent(new Event(chosenGameVersionUpdatedEvent));
  } catch { /* Play works without preferences. */ }
}

const saveNamespaces = new Map();
const namespacePrefix = "scummweb.save-namespace.v1:";

export function readVersionSaveNamespace(versionId) {
  if (saveNamespaces.has(versionId)) return saveNamespaces.get(versionId);
  try {
    const namespace = window.localStorage.getItem(namespacePrefix + versionId);
    if (/^version-[a-f0-9]{64}$/.test(namespace)) return namespace;
  } catch { /* Storage may be unavailable. */ }
  return null;
}

export async function getVersionSaveNamespace(versionId) {
  const cached = readVersionSaveNamespace(versionId);
  if (cached) return cached;
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(versionId));
  const namespace = "version-" + Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
  saveNamespaces.set(versionId, namespace);
  try { window.localStorage.setItem(namespacePrefix + versionId, namespace); } catch { /* Optional lookup cache. */ }
  return namespace;
}

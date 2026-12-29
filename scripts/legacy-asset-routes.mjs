import assert from "node:assert/strict";
import { artworkObjectUrl } from "../lib/artwork-storage.mjs";
import { publicReleaseAsset } from "../lib/public-release-assets.mjs";
import { DEFAULT_GAMES_ORIGIN } from "../lib/site-config.mjs";
import { retiredManifests } from "../lib/retired-manifests.mjs";

// Exact retired input hashes only. Current images are addressed by their own digest.
const pastCards = new Map([
  ["dreamweb", "1e8e7eb571e37b4acf37bcd3cea05c7c262172d94543c780a87f24efc20198f3"],
  ["zork-ii-the-wizard-of-frobozz", "9a13cbbb9778a5df455bda073931c991c80efaa237bd24bd3a573fae9ea31305"],
  ["nippon-safes-inc", "0334c0f23dea9477ed5bb85ff8150a6f7584b7c59f86d11a5d43d9c5b61486c2"],
  ["zork-iii-the-dungeon-master", "17b085d6c72dd764f0cf856259526bccdf982ca7880cab2a2941fc3ef1518c90"],
  ["hi-res-adventure-1-mystery-house", "042bec3fbba7210edf046514dbb01876089872ba5271ee6e6d94aca228617f0e"],
  ["drascula-the-vampire-strikes-back", "99f98b6ffccb401efadc87fd76d19678b0227c2a6c01132be99f4cb21f9f57e8"],
]);

export function pastCardPath(path) {
  const match = /^\/social-cards\/([a-z0-9-]+)-([a-f0-9]{64})\.jpg$/.exec(path);
  const old = match && pastCards.get(match[1]);
  return old && old !== match[2] ? path.replace(match[2], old) : null;
}

export const retiredArtwork = [
  "/launcher/responsive/neverhood-scummweb-generated-2026-11-05-r1-hero-640.webp",
  "/launcher/responsive/kyra2-scummweb-generated-2026-11-05-r2-hero-1280.webp",
  "/launcher/responsive/lsl7-scummweb-generated-2026-11-05-r1-hero-1280.webp",
  "/launcher/responsive/myst-scummweb-generated-2026-11-06-r1-cover-480.webp",
  "/launcher/gk1-scummweb-generated-2026-11-06-r1-hero.webp",
  "/launcher/lsl7-scummweb-generated-2026-11-05-r1-hero.webp",
  "/launcher/responsive/msastrochicken-scummweb-generated-2026-11-06-r1-hero-640.webp",
  "/launcher/responsive/putt-putt-travels-through-time-scummweb-generated-2026-11-07-r1-hero-640.webp",
  "/launcher/optimized/drascula-shot-2.webp",
  "/launcher/responsive/indiana-jones-and-the-fate-of-atlantis-demo-shot-3-480.webp",
  "/launcher/responsive/retro-local-road-shot-480.webp",
  "/launcher/responsive/retro-local-road-shot-640.webp",
  "/launcher/responsive/retro-made-rodney-shot-320.webp",
  "/launcher/responsive/retro-tsage-ringworld-shot-2-320.webp",
  "/launcher/responsive/retro-tsage-ringworld-shot-320.webp",
  "/launcher/responsive/riven-scummweb-generated-2026-11-05-r1-hero-1280.webp",
  "/launcher/responsive/riven-scummweb-generated-2026-11-05-r1-hero-960.webp",
  "/launcher/responsive/riven-scummweb-generated-2026-11-06-r1-cover-640.webp",
  "/launcher/responsive/road-scummweb-generated-2026-11-06-r1-cover-480.webp",
  "/launcher/responsive/road-scummweb-generated-2026-11-06-r1-hero-640.webp",
  "/launcher/responsive/rodney-scummweb-generated-2026-11-05-r1-hero-960.webp",
  "/launcher/responsive/rodney-scummweb-generated-2026-11-06-r1-cover-480.webp",
  "/launcher/responsive/rodney-scummweb-generated-2026-11-06-r1-cover-640.webp",
  "/launcher/responsive/samnmax-shot-320.webp",
  "/launcher/retro-made-rodney-shot-2.webp",
  "/launcher/retro-made-rodney-shot-3.webp",
  "/launcher/retro-made-rodney-shot.webp",
  "/launcher/retro-mohawk-riven-shot-3.webp",
  "/launcher/retro-tsage-ringworld-poster.webp",
  "/launcher/road-scummweb-generated-2026-11-06-r1-cover.webp",
  "/launcher/responsive/putt-putt-saves-the-zoo-publisher-portrait-cover-320.webp",
  "/launcher/responsive/pajama-sam-2-publisher-portrait-cover-320.webp",
  "/launcher/responsive/putt-putt-travels-through-time-publisher-portrait-cover-320.webp",
  "/launcher/responsive/freddi-fish-4-publisher-portrait-cover-320.webp",
];

const aliases = [
  ["manifest.json", retiredManifests],
  ["brand/web-seo/apple-touch-icon.png", ["/apple-touch-icon.png", "/apple-touch-icon-precomposed.png"]],
];

function redirect(paths, url) {
  return {
    src: "^(?:" + paths.map(path => path.replaceAll(".", "\\.")).join("|") + ")$",
    status: 307,
    headers: { Location: url, "Cache-Control": "no-cache" },
  };
}

export function legacyAssetRoutes(files) {
  const routes = aliases.map(([name, paths]) => {
    const file = files.find(item => item.source === name);
    assert.ok(file, "Missing published asset: " + name);
    assert.equal(file.url, publicReleaseAsset("/" + name, file.sha256).url);
    return redirect(paths, file.url);
  });
  for (const path of retiredArtwork) {
    const url = artworkObjectUrl(path);
    assert.ok(url?.startsWith(DEFAULT_GAMES_ORIGIN + "/artwork/"), "Missing artwork: " + path);
    routes.push(redirect([path], url));
  }
  return routes;
}

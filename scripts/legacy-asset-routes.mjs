import assert from "node:assert/strict";
import { artworkObjectUrl } from "../lib/artwork-storage.mjs";
import { publicReleaseAsset } from "../lib/public-release-assets.mjs";
import { DEFAULT_GAMES_ORIGIN } from "../lib/site-config.mjs";
import { retiredManifests } from "../lib/retired-manifests.mjs";

// Exact retired input hashes only. Current images are addressed by their own digest.
const pastCards = new Map([
  ["beneath-a-steel-sky", "5f752d1fd44010106f0ba7f6933c04bd8c82d22c44ddf4b81c2cc26f5a165c57"],
  ["grim-fandango-demo", "ddb60a337d56f287f28248a9d0dbf32e30d06c033a1ce6dac6cf013e397f8ff3"],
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
  "/launcher/arthurs-teacher-trouble-scummweb-generated-2026-11-07-r1-hero.webp",
  "/launcher/bass-gameplay-shot-garden.png",
  "/launcher/castle-master-scummweb-generated-2026-11-09-r1-cover.webp",
  "/launcher/draci-scummweb-generated-2026-11-05-r1-hero.webp",
  "/launcher/draci-scummweb-generated-2026-11-06-r1-cover.webp",
  "/launcher/drascula-scummweb-generated-2026-11-05-r1-cover.webp",
  "/launcher/drascula-scummweb-generated-2026-11-05-r1-hero.webp",
  "/launcher/drascula-shot-2.png",
  "/launcher/drascula-shot-3.png",
  "/launcher/dreamweb-scummweb-generated-2026-11-05-r1-cover.webp",
  "/launcher/dreamweb-scummweb-generated-2026-11-05-r1-hero.webp",
  "/launcher/dreamweb-shot-2.png",
  "/launcher/escape-from-monkey-island-scummweb-generated-2026-11-08-r2-cover.webp",
  "/launcher/freddypharkas-scummweb-generated-2026-11-05-r2-hero.webp",
  "/launcher/gob1-scummweb-generated-2026-11-05-r1-hero.webp",
  "/launcher/lets-explore-the-farm-scummweb-generated-2026-11-07-r1-hero.webp",
  "/launcher/lure-scummweb-generated-2026-11-05-r1-cover.webp",
  "/launcher/lure-scummweb-generated-2026-11-05-r1-hero.webp",
  "/launcher/monkey-demo-scummweb-generated-2026-11-05-r1-hero.webp",
  "/launcher/nippon-en-shot-2.png",
  "/launcher/nippon-scummweb-generated-2026-11-05-r1-cover.webp",
  "/launcher/nippon-scummweb-generated-2026-11-05-r1-hero.webp",
  "/launcher/optimized/bass-gameplay-shot-travelco.webp",
  "/launcher/optimized/zork-iii-the-dungeon-master-shot-2.webp",
  "/launcher/putt-putt-travels-through-time-scummweb-generated-2026-11-07-r1-cover.webp",
  "/launcher/queen-scummweb-generated-2026-11-05-r1-cover.webp",
  "/launcher/queen-scummweb-generated-2026-11-05-r1-hero.webp",
  "/launcher/queen-shot-1.png",
  "/launcher/responsive/arthurs-teacher-trouble-2026-11-20-portrait-cover-640.webp",
  "/launcher/responsive/bass-gameplay-shot-travelco-320.webp",
  "/launcher/responsive/bass-gameplay-shot-walkway-320.webp",
  "/launcher/responsive/brstorm-scummweb-generated-2026-11-06-r1-hero-1280.webp",
  "/launcher/responsive/draci-scummweb-generated-2026-11-05-r1-hero-1280.webp",
  "/launcher/responsive/draci-scummweb-generated-2026-11-05-r1-hero-960.webp",
  "/launcher/responsive/draci-scummweb-generated-2026-11-06-r1-cover-320.webp",
  "/launcher/responsive/draci-scummweb-generated-2026-11-06-r1-cover-480.webp",
  "/launcher/responsive/drascula-scummweb-generated-2026-11-05-r1-cover-320.webp",
  "/launcher/responsive/drascula-scummweb-generated-2026-11-05-r1-cover-480.webp",
  "/launcher/responsive/drascula-scummweb-generated-2026-11-05-r1-cover-640.webp",
  "/launcher/responsive/drascula-scummweb-generated-2026-11-05-r1-hero-1280.webp",
  "/launcher/responsive/drascula-scummweb-generated-2026-11-05-r1-hero-640.webp",
  "/launcher/responsive/drascula-scummweb-generated-2026-11-05-r1-hero-960.webp",
  "/launcher/responsive/drascula-shot-1-640.webp",
  "/launcher/responsive/dreamweb-scummweb-generated-2026-11-05-r1-cover-480.webp",
  "/launcher/responsive/dreamweb-scummweb-generated-2026-11-05-r1-cover-640.webp",
  "/launcher/responsive/dreamweb-scummweb-generated-2026-11-05-r1-hero-1280.webp",
  "/launcher/responsive/dreamweb-scummweb-generated-2026-11-05-r1-hero-640.webp",
  "/launcher/responsive/dreamweb-scummweb-generated-2026-11-05-r1-hero-960.webp",
  "/launcher/responsive/escape-from-monkey-island-scummweb-generated-2026-11-09-r2-hero-640.webp",
  "/launcher/responsive/freddi-fish-1-scummweb-generated-2026-11-07-r1-cover-320.webp",
  "/launcher/responsive/freddi-fish-2-scummweb-generated-2026-11-07-r1-hero-1280.webp",
  "/launcher/responsive/freddi-fish-2-scummweb-generated-2026-11-07-r1-hero-960.webp",
  "/launcher/responsive/hires1-scummweb-generated-2026-11-05-r1-hero-960.webp",
  "/launcher/responsive/lure-scummweb-generated-2026-11-05-r1-cover-320.webp",
  "/launcher/responsive/lure-scummweb-generated-2026-11-05-r1-cover-480.webp",
  "/launcher/responsive/lure-scummweb-generated-2026-11-05-r1-cover-640.webp",
  "/launcher/responsive/lure-scummweb-generated-2026-11-05-r1-hero-640.webp",
  "/launcher/responsive/lure-scummweb-generated-2026-11-05-r1-hero-960.webp",
  "/launcher/responsive/nippon-scummweb-generated-2026-11-05-r1-cover-320.webp",
  "/launcher/responsive/nippon-scummweb-generated-2026-11-05-r1-cover-480.webp",
  "/launcher/responsive/nippon-scummweb-generated-2026-11-05-r1-cover-640.webp",
  "/launcher/responsive/nippon-scummweb-generated-2026-11-05-r1-hero-1280.webp",
  "/launcher/responsive/nippon-scummweb-generated-2026-11-05-r1-hero-640.webp",
  "/launcher/responsive/nippon-scummweb-generated-2026-11-05-r1-hero-960.webp",
  "/launcher/responsive/pegasus-scummweb-generated-2026-11-06-r1-cover-640.webp",
  "/launcher/responsive/putt-putt-enters-the-race-scummweb-generated-2026-11-07-r1-cover-320.webp",
  "/launcher/responsive/putt-putt-enters-the-race-scummweb-generated-2026-11-07-r1-hero-960.webp",
  "/launcher/responsive/putt-putt-joins-the-parade-scummweb-generated-2026-11-07-r1-hero-640.webp",
  "/launcher/responsive/putt-putt-saves-the-zoo-scummweb-generated-2026-11-07-r1-cover-480.webp",
  "/launcher/responsive/queen-scummweb-generated-2026-11-05-r1-cover-480.webp",
  "/launcher/responsive/queen-scummweb-generated-2026-11-05-r1-cover-640.webp",
  "/launcher/responsive/queen-scummweb-generated-2026-11-05-r1-hero-1280.webp",
  "/launcher/responsive/queen-scummweb-generated-2026-11-05-r1-hero-640.webp",
  "/launcher/responsive/queen-scummweb-generated-2026-11-05-r1-hero-960.webp",
  "/launcher/responsive/quest-for-infamy-scummweb-generated-2026-11-09-r1-cover-480.webp",
  "/launcher/responsive/retro-draci-draci-shot-2-320.webp",
  "/launcher/responsive/retro-made-rtz-shot-3-320.webp",
  "/launcher/responsive/retro-mads-nebular-shot-3-320.webp",
  "/launcher/responsive/retro-sci-freddypharkas-shot-2-320.webp",
  "/launcher/responsive/retro-sci-gk1-poster-320.webp",
  "/launcher/responsive/retro-sci-torin-shot-320.webp",
  "/launcher/responsive/sfinx-scummweb-generated-2026-11-05-r1-cover-320.webp",
  "/launcher/responsive/sfinx-scummweb-generated-2026-11-05-r1-cover-640.webp",
  "/launcher/responsive/sfinx-scummweb-generated-2026-11-05-r1-hero-1280.webp",
  "/launcher/responsive/sfinx-scummweb-generated-2026-11-05-r1-hero-640.webp",
  "/launcher/responsive/sfinx-scummweb-generated-2026-11-05-r1-hero-960.webp",
  "/launcher/responsive/simon1-scummweb-generated-2026-11-05-r1-hero-1280.webp",
  "/launcher/responsive/sky-scummweb-generated-2026-11-05-r1-hero-1280.webp",
  "/launcher/responsive/sky-scummweb-generated-2026-11-05-r1-hero-640.webp",
  "/launcher/responsive/sky-scummweb-generated-2026-11-05-r2-cover-320.webp",
  "/launcher/responsive/slater-and-charlie-go-camping-scummweb-generated-2026-11-07-r1-cover-480.webp",
  "/launcher/responsive/slater-and-charlie-go-camping-scummweb-generated-2026-11-07-r1-hero-1280.webp",
  "/launcher/responsive/soltys-scummweb-generated-2026-11-05-r1-hero-640.webp",
  "/launcher/responsive/sq6-scummweb-generated-2026-11-06-r1-cover-640.webp",
  "/launcher/responsive/sword25-cover-320.webp",
  "/launcher/responsive/sword25-scummweb-generated-2026-11-05-r1-cover-320.webp",
  "/launcher/responsive/sword25-scummweb-generated-2026-11-05-r1-cover-480.webp",
  "/launcher/responsive/sword25-scummweb-generated-2026-11-05-r1-hero-960.webp",
  "/launcher/responsive/the-new-kid-on-the-block-scummweb-generated-2026-11-07-r1-hero-640.webp",
  "/launcher/responsive/thinker1-scummweb-generated-2026-11-06-r1-cover-640.webp",
  "/launcher/responsive/tony-scummweb-generated-2026-11-06-r1-cover-320.webp",
  "/launcher/responsive/torin-scummweb-generated-2026-11-06-r1-cover-320.webp",
  "/launcher/responsive/touche-scummweb-generated-2026-11-05-r1-hero-960.webp",
  "/launcher/responsive/zork-1-scummweb-generated-2026-11-08-r1-cover-320.webp",
  "/launcher/responsive/zork-2-scummweb-generated-2026-11-08-r2-hero-1280.webp",
  "/launcher/retro-draci-draci-shot.webp",
  "/launcher/retro-kyra-kyra2-poster.webp",
  "/launcher/retro-kyra-lol-shot-play-2.webp",
  "/launcher/retro-lure-lure-shot-play-1.webp",
  "/launcher/retro-mads-nebular-shot-2.webp",
  "/launcher/retro-mohawk-ruff-shot-2.webp",
  "/launcher/retro-sci-lsl7-shot-3.webp",
  "/launcher/retro-sci-slater-shot-1.webp",
  "/launcher/retro-sci-torin-shot-3.webp",
  "/launcher/retro-scumm-airport-shot-1.webp",
  "/launcher/retro-scumm-pajama2-shot-3.webp",
  "/launcher/retro-scumm-pajama3-shot-3.webp",
  "/launcher/retro-sherlock-scalpel-shot-2.webp",
  "/launcher/retro-tony-tony-shot-3.webp",
  "/launcher/sfinx-scummweb-generated-2026-11-05-r1-cover.webp",
  "/launcher/sfinx-scummweb-generated-2026-11-05-r1-hero.webp",
  "/launcher/sfinx-shot-1.webp",
  "/launcher/simon2-scummweb-generated-2026-11-06-r1-cover.webp",
  "/launcher/sword1-scummweb-generated-2026-11-06-r1-cover.webp",
  "/launcher/sword25-shot-2.png",
  "/launcher/tony-scummweb-generated-2026-11-05-r1-hero.webp",
  "/launcher/torin-scummweb-generated-2026-11-05-r1-hero.webp",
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
  "/launcher/responsive/sheila-rae-the-brave-scummweb-generated-2026-11-07-r1-hero-1280.webp",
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

// These aliases resolve to one public, verified object for the whole release.
// The hostname purge on promotion and rollback invalidates the edge copy.
export function imageRedirectHeaders(url) {
  return { Location: url, "Cache-Control": "no-cache", "Cloudflare-CDN-Cache-Control": "public, max-age=86400" };
}

function redirect(paths, headers) {
  return {
    src: "^(?:" + paths.map(path => path.replaceAll(".", "\\.")).join("|") + ")$",
    status: 307,
    headers,
  };
}

export function legacyAssetRoutes(files) {
  const routes = aliases.map(([name, paths]) => {
    const file = files.find(item => item.source === name);
    assert.ok(file, "Missing published asset: " + name);
    assert.equal(file.url, publicReleaseAsset("/" + name, file.sha256).url);
    return redirect(paths, { Location: file.url, "Cache-Control": "no-cache" });
  });
  for (const path of retiredArtwork) {
    const url = artworkObjectUrl(path);
    assert.ok(url?.startsWith(DEFAULT_GAMES_ORIGIN + "/artwork/"), "Missing artwork: " + path);
    routes.push(redirect([path], imageRedirectHeaders(url)));
  }
  return routes;
}

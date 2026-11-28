import catalog from "../scummvm-shell/games.json" with { type: "json" };
import { getDisplayTitle } from "../lib/catalog.mjs";
import { getGamePresentation, getImportedGamePresentation } from "./game-presentation.js";

// Distinctive data-file groups identify a title, not its language or edition.
// Keep generic names (resource.map, 00.lfl, vol.cat, etc.) out of these rules.
const fileGroups = [
  ["Beneath a Steel Sky", ["sky.dnr", "sky.dsk"]],
  ["Day of the Tentacle", ["tentacle.000", "tentacle.001"]],
  ["Indiana Jones and the Fate of Atlantis", ["atlantis.000", "atlantis.001"]],
  ["Monkey Island 2: LeChuck's Revenge", ["monkey2.000", "monkey2.001"]],
  ["Sam & Max Hit the Road", ["samnmax.000", "samnmax.001"]],
];

const catalogByTarget = new Map(catalog.games.map(game => [game.target, game]));

function bundledSignature(target, files) {
  const game = catalogByTarget.get(target);
  if (!game) return null;
  return { title: getDisplayTitle(game.title), target, engineId: game.engineId, gameId: game.gameId, files };
}

// Shared SCUMM filenames need size AND CRC-32 matches from known game data.
// These are ZIP directory signatures, not proof that ScummVM can run the game.
const signatures = [
  bundledSignature("mage-demo", [
    ["mages demo.exe", 6638570, 4142230878],
    ["mages demo.002", 5841753, 340964810],
    ["mages demo.001", 109544095, 3764993321],
  ]),
  bundledSignature("bbvs-loogie-demo", [["bbloogie.000", 324764, 4022305622], ["bbloogie.exe", 393728, 1031631760]]),
  bundledSignature("slater-demo", [["resource.map", 1409, 989309201], ["resource.000", 377394, 3589100655], ["resource.msg", 1364, 2314138439]]),
  bundledSignature("msastrochicken-demo", [
    ["resource.map", 1158, 3876752578],
    ["resource.001", 229737, 1211620517],
    ["sierra.exe", 110353, 3803814439],
  ]),
  bundledSignature("funseeker-demo", [["resource.map", 282, 2832575178], ["resource.001", 40692, 3063887796], ["sciv.exe", 75075, 2912399413]]),
  bundledSignature("maniac-demo", [["maniacdemo.d64", 174848, 846994005]]),
  bundledSignature("newkid-demo", [["newkid.512", 561, 3039353385], ["shadone.ibm", 1363607, 238202727], ["shadtwo.ibm", 1468430, 3615371406]]),
  bundledSignature("ruff-demo", [["p01ep.ibm", 2744050, 2588385377], ["p01sp.ibm", 2767560, 2980424538], ["ruff.512", 693, 2000887134]]),
  bundledSignature("arthur-demo", [["p01e.ibm", 3374954, 1365000791], ["p01s.ibm", 3609898, 2006794541], ["pages.512", 642, 2220535430]]),
  bundledSignature("grandma-demo", [
    ["p01e.ibm", 2432263, 3086336102],
    ["p01j.ibm", 2423661, 3599050856],
    ["p01s.ibm", 2567284, 355773652],
    ["pages.512", 824, 4215291410],
  ]),
  bundledSignature("arthurbday-demo", [
    ["birthday.512", 699, 2545112256],
    ["p01ep.ibm", 2478313, 1454066852],
    ["p01sp.ibm", 2837914, 702361151],
  ]),
  bundledSignature("tortoise-demo", [["p01ep.ibm", 3493499, 2155196281], ["p01sp.ibm", 3462902, 2216245485], ["tortoise.512", 636, 1799113419]]),
  bundledSignature("farm-demo", [["farmdemo.he0", 18149, 4064708643], ["farmdemo.he1", 8141104, 4243023337]]),
  bundledSignature("airport-demo", [["airdemo.he0", 51131, 3554372771], ["airdemo.he1", 28668826, 3361941333]]),
  bundledSignature("bluesbirthday-demo", [
    ["bluesbirthdaydemo.he0", 15789, 4262623801],
    ["bluesbirthdaydemo.(a)", 14266316, 388128617],
    ["bluesbirthdaydemo.(b)", 2679222, 2749443637],
  ]),
  bundledSignature("bluesabctime-demo", [["bluesabctimedemo.he0", 12186, 541661588], ["bluesabctimedemo.(a)", 3892429, 4009412535]]),
  bundledSignature("thinkerk-demo", [["kinddemo.he0", 29789, 1887773344], ["kinddemo.he1", 7003070, 2334537534]]),
  bundledSignature("thinker1-demo", [["1grademo.he0", 30919, 813602397], ["1grademo.he1", 8031672, 3070787722]]),
  bundledSignature("brstorm-demo", [["brstorm.he0", 5433, 2011138004], ["brstorm.he1", 237722, 491020587]]),
  bundledSignature("football-demo", [["footdemo.he0", 23135, 1468339392], ["footdemo.he2", 10696556, 3909202253]]),
  bundledSignature("fbear-demo", [["fbdemo.he0", 9593, 2725358755], ["fbdemo.he1", 1176219, 1667533979]]),
  bundledSignature("spyozon-demo", [["sf3-demo.he0", 15317, 1494850748], ["sf3-demo.he2", 5876993, 2107715046]]),
  bundledSignature("puttmoon-demo", [["moondemo.he0", 8856, 3451413547], ["moondemo.he1", 933372, 1040395290]]),
  bundledSignature("puttrace-demo", [["racedemo.he0", 13108, 25833763], ["racedemo.(a)", 6406987, 1004425682]]),
  bundledSignature("pajama3-demo", [["pj3demo.he0", 13911, 1009492682], ["pj3demo.(a)", 5476892, 450480674]]),
  bundledSignature("freddi4-demo", [["ff4demo.he0", 13600, 2900540967], ["ff4demo.(a)", 6322129, 3496239882]]),
  bundledSignature("freddi3-demo", [["f3-mdemo.he0", 22718, 3705901357], ["f3-mdemo.he1", 5579470, 864671203]]),
  bundledSignature("lsl7-demo", [["resmap.000", 2695, 285310727], ["ressci.000", 10195878, 2468665899]]),
  bundledSignature("phantasmagoria-demo", [["resmap.001", 11518, 1988159651], ["ressci.001", 65844612, 3646433611]]),
  bundledSignature("queen", [["queen.1c", 97380030, 2505654023]]),
  bundledSignature("lighthouse-demo", [["resmap.000", 1525, 1708619834], ["ressci.000", 11494351, 2082545035]]),
  bundledSignature("shivers-demo", [["resmap.000", 7069, 592407770], ["ressci.000", 37404155, 377852859]]),
  bundledSignature("torin-demo", [["resmap.000", 3403, 3083944811], ["ressci.000", 5073868, 1095201545]]),
  bundledSignature("nebular-demo", [["section1.hag", 192065, 2775015795], ["section9.hag", 543156, 2326445887]]),
  bundledSignature("tucker-demo", [["infobar.txt", 203, 2809140262], ["tucker.exe", 233145, 3209492942]]),
  bundledSignature("scalpel-demo", [["talk.lib", 121102, 1973471485], ["res03.rrm", 140669, 3291922347]]),
  bundledSignature("rtz-demo", [["rtzcd.red", 130683, 769598157], ["rtzcd.prj", 43016792, 2406992190]]),
  bundledSignature("tony-demo", [
    ["roasted.mpc", 39211, 3632859460],
    ["roasted.mpr", 14972409, 2203660658],
    ["voices.vdb", 20189260, 2600640084],
  ]),
  bundledSignature("touche-demo", [["touche.dat", 8720683, 3670628460], ["obj", 5503572, 1897254655]]),
  bundledSignature("pajama2-demo", [["pj2demo.he0", 58749, 374208885], ["pj2demo.he1", 6103756, 4209458581]]),
  bundledSignature("freddi2-demo", [["ff2-demo.he0", 27298, 1506492051], ["ff2-demo.he1", 16911456, 1972877193]]),
  bundledSignature("putttime-demo", [["timedemo.he0", 18394, 3353746237], ["timedemo.he1", 12042331, 451864772]]),
  bundledSignature("puttzoo-demo", [["zoodemo.he0", 14337, 1935052607], ["zoodemo.he1", 13326164, 1569084410]]),
  bundledSignature("lol-demo", [["general.pak", 710633, 385577937], ["l01.pak", 68733, 2853084991]]),
  bundledSignature("kyra2-demo", [["thanks.cps", 7768, 3139399110], ["hofcd.exe", 199284, 1859532215]]),
  bundledSignature("simon2", [["gsptr30", 58757, 2279999647], ["simon2.gme", 4187270, 1777768517]]),
  bundledSignature("simon1-demo", [["gamepc", 30879, 1563266732], ["simon.gme", 1237886, 3194878688]]),
  bundledSignature("toon-demo", [["local.pak", 2680573, 3491990584], ["generic.svl", 7739319, 281706566]]),
  bundledSignature("neverhood-demo", [["a.blb", 11973, 2870863031], ["nevdemo.blb", 22564568, 3388389503]]),
  bundledSignature("spyfox-demo", [["foxdemo.he0", 20103, 1482007684], ["foxdemo.he1", 14746318, 1132169902]]),
  bundledSignature("pajama-demo", [["pjs-demo.he0", 18354, 4124670312], ["pjs-demo.he1", 13164357, 3769183567]]),
  bundledSignature("freddi-demo", [["freddemo.he0", 9779, 2319558390], ["freddemo.he1", 6141457, 1951420878]]),
  bundledSignature("puttputt-demo", [["puttdemo.he0", 8269, 921152807], ["puttdemo.he1", 826701, 2065697123]]),
  bundledSignature("technobabylon-demo", [["technobabylon.exe", 595787927, 1286211410], ["speech.vox", 54621204, 1148941554]]),
  bundledSignature("primordia-demo", [["primordia.exe", 727898212, 584883832], ["speech.vox", 212231939, 2479583785]]),
  bundledSignature("geminirue-demo", [["gemini rue demo.exe", 61839853, 1256240307], ["speech.vox", 103642847, 1984807282]]),
  bundledSignature("myst-demo", [["demo.dat", 488921, 3831070402], ["slides.dat", 9483618, 1854365890]]),
  bundledSignature("sq6-demo", [["resource.map", 2572, 1622953036], ["resource.000", 2272050, 3325270940]]),
  bundledSignature("freddypharkas-demo", [["resource.map", 1918, 1006686103], ["resource.000", 957382, 1863300513]]),
  bundledSignature("gk1-demo", [["resource.map", 2490, 2514227026], ["resource.000", 1718450, 661574477]]),
  bundledSignature("gob3-demo", [["intro.stk", 395561, 546295456], ["imd.itk", 83129, 1237808976]]),
  bundledSignature("gob2-demo", [["intro.stk", 492226, 2476912281], ["all.ask", 6078, 581017231]]),
  bundledSignature("gob1-demo", [["intro.stk", 280044, 1661689621], ["disk1.stk", 662036, 670765929]]),
  bundledSignature("dw-demo", [["dw.gra", 781676, 2418090083], ["english.smp", 51889165, 1007388091]]),
  bundledSignature("sword2-demo", [["general.clu", 8030769, 1224036629], ["docks.clu", 20262263, 238789565]]),
  bundledSignature("sword1-demo", [["scripts.clm", 1088468, 3493304599], ["swordres.rif", 59788, 2626330415]]),
  bundledSignature("dig-demo", [["dig.la0", 3472, 0x0d806066], ["dig.la1", 13564378, 0x792615a2]]),
  bundledSignature("samnmax-demo", [["samdemo.000", 7505, 0x112b0cbd], ["samdemo.001", 1190282, 0xa0b3f988]]),
  bundledSignature("ft-demo", [["ft.000", 7885, 0x5a4b7e9a], ["ft.001", 50371781, 0xb93903c9]]),
  {
    title: "God of Thunder",
    files: [["gotres.dat", 739710, 34139293]],
  },
  {
    title: "Hi-Res Adventure #1: Mystery House",
    files: [["mysthous.dsk", 143360, 1258297292]],
  },
  {
    title: "Sołtys",
    files: [["vol.cat", 50176, 623096146], ["vol.dat", 8430868, 1606659223]],
  },
  {
    title: "Sfinx",
    files: [["vol.cat", 129024, 950468179], ["vol.dat", 34182773, 4051689322]],
  },
  {
    title: "Drascula: The Vampire Strikes Back",
    files: [["packet.001", 32847563, 1048178371]],
  },
  {
    title: "Lure of the Temptress",
    files: [["disk1.vga", 618944, 893859565], ["disk2.vga", 659616, 4000140536]],
  },
  {
    title: "Flight of the Amazon Queen",
    files: [["queen.1", 190787021, 501481959]],
  },
  {
    title: "Nippon Safes, Inc.",
    files: [["disk0", 208437, 4075295742], ["disk1", 901120, 3732423185]],
  },
  bundledSignature("monkey-demo", [["000.lfl", 7607, 0x719585d5], ["disk01.lec", 266281, 0x2afb1b41]]),
  bundledSignature("comi-demo", [["comi.la0", 18041, 0x2f43bb49], ["comi.la1", 10579949, 0x1ea49b19]]),
  {
    title: "Indiana Jones and the Last Crusade",
    files: [["00.lfl", 5361, 0x1145ddda], ["01.lfl", 43865, 0x373099bb]],
  },
].filter(Boolean);

export function getArchiveGamePresentation(files) {
  const directories = new Map();
  for (const [path, size, crc] of files) {
    const normalized = path.replaceAll("\\", "/").toLowerCase();
    const separator = normalized.lastIndexOf("/");
    const directory = normalized.slice(0, separator + 1);
    if (!directories.has(directory)) directories.set(directory, new Map());
    directories.get(directory).set(normalized.slice(separator + 1), [size, crc]);
  }

  const matches = new Map();
  for (const entries of directories.values()) {
    for (const [title, names] of fileGroups) {
      if (names.every((name) => entries.get(name)?.[0] > 0)) matches.set(title, { title });
    }
    for (const signature of signatures) {
      if (signature.files.every(([name, size, crc]) => {
        const entry = entries.get(name);
        return entry?.[0] === size && entry[1] === crc;
      })) matches.set(signature.title, signature);
    }
  }
  // Do not choose an arbitrary title from an archive containing multiple games.
  if (matches.size !== 1) return null;
  const [match] = matches.values();
  const game = match.target ? getGamePresentation({
    target: match.target, engineId: match.engineId, gameId: match.gameId, displayTitle: match.title,
  }) : getImportedGamePresentation(`${match.title}.zip`);
  return game ? { ...game, badge: "Remote game" } : null;
}

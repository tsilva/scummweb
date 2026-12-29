import { getVersionedSiteAssetPath } from "./asset-paths.js";
import { getPublicReleaseUrl } from "../lib/public-release-assets.mjs";
import retroGameArtwork from "./retro-game-artwork.json" with { type: "json" };

const importedAdventureGames = [
  {
    target: "tentacle",
    titles: ["Day of the Tentacle", "Maniac Mansion: Day of the Tentacle"],
    studio: "LucasArts",
    year: "1993",
    summary: "Send Bernard, Hoagie, and Laverne through time to stop Purple Tentacle from taking over the world.",
  },
  {
    target: "loom",
    titles: ["Loom"],
    studio: "Lucasfilm Games",
    year: "1990",
    summary: "Play musical drafts as Bobbin Threadbare and discover what happened to the Weavers.",
  },
  {
    target: "maniac",
    titles: ["Maniac Mansion"],
    studio: "Lucasfilm Games",
    year: "1987",
    summary: "Pick a team of teenagers to explore Dr. Fred's mansion and rescue Sandy.",
  },
  {
    target: "monkey2",
    titles: ["Monkey Island 2: LeChuck's Revenge"],
    studio: "Lucasfilm Games",
    year: "1991",
    summary: "Search for the treasure of Big Whoop as the undead pirate LeChuck returns for revenge.",
  },
  {
    target: "samnmax",
    titles: ["Sam & Max Hit the Road", "Sam and Max Hit the Road"],
    studio: "LucasArts",
    year: "1993",
    summary: "Join freelance police Sam and Max on a road trip to track down a missing carnival Bigfoot.",
  },
  {
    target: "zak",
    titles: ["Zak McKracken and the Alien Mindbenders"],
    studio: "Lucasfilm Games",
    year: "1988",
    summary: "Follow tabloid reporter Zak McKracken as he uncovers an alien plot to make Earth stupid.",
  },
  {
    target: "grim",
    engineId: "grim",
    titles: ["Grim Fandango"],
    genre: "Noir comedy adventure",
    category: "Mystery & thriller",
    studio: "LucasArts",
    year: "1998",
    summary: "Follow Manny Calavera as he searches for Meche across the Land of the Dead.",
  },
  {
    target: "monkey4",
    engineId: "grim",
    titles: ["Escape from Monkey Island"],
    genre: "Pirate comedy adventure",
    category: "Comedy",
    studio: "LucasArts",
    year: "2000",
    summary: "Help Guybrush and Elaine stop a plot to take over the Caribbean.",
  },
];

function numberedScreenshots(slug, count = 3, extension = "png") {
  return Array.from({ length: count }, (_, index) => `/launcher/${slug}-shot-${index + 1}.${extension}`);
}

function bundledGameplayGallery(slug, edition, scenes, extension = "png") {
  return {
    screenshots: numberedScreenshots(slug, scenes.length, extension),
    sources: {
      screenshots: scenes.map((scene) => ({
        kind: "gameplay",
        page: `https://scummweb.tsilva.eu/${slug}/play`,
        edition,
        scene,
        credit: "Original gameplay captured in ScummWEB",
      })),
    },
  };
}

const bundledArtworkByTarget = {
  "grim-demo": {
    heroImage: "/launcher/grim-fandango-scummweb-generated-2026-11-09-r2-hero.webp",
    posterImage: "/launcher/grim-fandango-scummweb-generated-2026-11-08-r1-cover.webp",
    ...bundledGameplayGallery("grim-fandango-demo", "English Windows small demo", [
      "Lost Souls' Alliance headquarters", "Alley outside the headquarters", "Street festival",
    ]),
  },
  "monkey4-demo": {
    heroImage: "/launcher/escape-from-monkey-island-scummweb-generated-2026-11-09-r2-hero.webp",
    posterImage: "/launcher/escape-from-monkey-island-scummweb-generated-2026-11-08-r2-cover.webp",
    ...bundledGameplayGallery("escape-from-monkey-island-demo", "English Windows web demo", [
      "Governor's mansion grounds", "Encounter with the catapult operator", "Path to the gate",
    ]),
  },
  zork1: {
    heroImage: "/launcher/zork-1-scummweb-generated-2026-11-08-r2-hero.webp",
    posterImage: "/launcher/zork-1-scummweb-generated-2026-11-08-r1-cover.webp",
    ...bundledGameplayGallery("zork-i-the-great-underground-empire", "English Z-machine v3", [
      "Mailbox west of the house", "Kitchen", "Living room",
    ]),
  },
  zork2: {
    heroImage: "/launcher/zork-2-scummweb-generated-2026-11-08-r2-hero.webp",
    posterImage: "/launcher/zork-2-scummweb-generated-2026-11-08-r1-cover.webp",
    ...bundledGameplayGallery("zork-ii-the-wizard-of-frobozz", "English Z-machine v3", [
      "Inside the Barrow", "Narrow Tunnel", "Foot Bridge",
    ]),
  },
  zork3: {
    heroImage: "/launcher/zork-3-scummweb-generated-2026-11-08-r1-hero.webp",
    posterImage: "/launcher/zork-3-scummweb-generated-2026-11-08-r1-cover.webp",
    ...bundledGameplayGallery("zork-iii-the-dungeon-master", "English Z-machine v3", [
      "Endless Stair", "Junction", "Creepy Crawl",
    ]),
  },
};

function bundledDemoArtwork(familyId, year, overrides) {
  const artwork = retroGameArtwork[familyId];
  return {
    ...artwork,
    title: `${artwork.title} (Demo)`,
    year,
    language: "en",
    ...overrides,
  };
}

function featuredClassicArtwork(slug, { coverRevision = 1, heroAsLandscape = false } = {}) {
  const heroImage = `/launcher/${slug}-scummweb-generated-2026-11-05-r1-hero.webp`;
  const posterImage = `/launcher/${slug}-scummweb-generated-2026-11-05-r${coverRevision}-cover.webp`;
  return {
    heroImage,
    heroImagePosition: "80% 38%",
    landscapeImage: heroAsLandscape ? heroImage : `/launcher/${slug}-cover.webp`,
    posterImage,
    spotlightImage: posterImage,
  };
}

const artByTarget = {
  "mage-demo": bundledDemoArtwork("ags:mage", "2013", {
    heroImageMobilePosition: "50% center",
    summary: "Play as Fire Mage D’arc in Himalaya Studios’ 2013 Kickstarter demo. Explore the Mage’s Tower and try its puzzles, spellbook, and combat system.",
    screenshotSourceTitle: "Mage's Initiation: Reign of the Elements",
  }),
  "bbvs-loogie-demo": bundledDemoArtwork("bbvs:bbvs", "1995", {
    heroImageMobilePosition: "79% -4vh",
    title: "MTV's Beavis and Butt-Head in Hock-A-Loogie (Demo)",
    genre: "Arcade comedy",
    category: "Action & arcade",
    summary: "Choose Beavis or Butt-Head and rack up hits from the roof of Highland High in the Hock-A-Loogie mini-game from Virtual Stupidity.",
    screenshotSourceTitle: "MTV's Beavis and Butt-Head in Virtual Stupidity",
  }),
  "slater-demo": bundledDemoArtwork("sci:slater", "1993", {
    heroImageMobilePosition: "83% -5vh",
    summary: "Join two dinosaurs outside a sporting-goods shop as they get ready to go camping. Click the characters for animations, or follow along as the story text lights up.",
  }),
  "msastrochicken-demo": bundledDemoArtwork("sci:msastrochicken", "1991", {
    heroImageMobilePosition: "77% -8vh",
    summary: "Fly Ms. Astro Chicken over a scrolling landscape and steer clear of dogs, windmills, and hunters in Sierra’s Space Quest arcade spin-off.",
  }),
  "funseeker-demo": bundledDemoArtwork("sci:funseeker", "1989", {
    heroImageMobilePosition: "100% -8vh",
    summary: "Leaf through Sierra’s tongue-in-cheek guide to Eastern Madera County, from a fiberglass talking bear to the mountain getaway of Bass Lake.",
  }),
  "maniac-demo": bundledDemoArtwork("scumm:maniac", "1987", {
    heroImageMobilePosition: "81% -9vh",
    summary: "Try the original Commodore 64 preview of Dr. Fred’s mansion. Explore the grounds in the hands-on demo or watch the self-running tour.",
  }),
  "newkid-demo": bundledDemoArtwork("mohawk:newkid", "1993", {
    heroImageMobilePosition: "80% -9vh",
    summary: "A boy challenges his own shadow in an animated poem by Jack Prelutsky. Read along or explore both interactive pages.",
  }),
  "ruff-demo": bundledDemoArtwork("mohawk:ruff", "1994", {
    heroImageMobilePosition: "95% -7vh",
    summary: "Join Ruff in the yard as he waits for his Sunday bone. Explore the animated story page or read along in English or Spanish.",
  }),
  "arthur-demo": bundledDemoArtwork("mohawk:arthur", "1992", {
    heroImageMobilePosition: "86% -9vh",
    title: "Arthur's Teacher Trouble (Demo)",
    summary: "Follow Arthur and Mr. Ratburn on the first day of school. Explore the animated hallway or read the story page in English or Spanish.",
  }),
  "grandma-demo": bundledDemoArtwork("mohawk:grandma", "1992", {
    heroImageMobilePosition: "84% -9vh",
    summary: "Set out for the beach with Little Critter and Grandma in this animated storybook preview. Choose English, Japanese or Spanish.",
  }),
  "arthurbday-demo": bundledDemoArtwork("mohawk:arthurbday", "1994", {
    heroImageMobilePosition: "78% -9vh",
    summary: "Join Arthur in the kitchen as he makes birthday invitations. Read the animated page in English or Spanish and click the calendar to see it come to life.",
  }),
  "tortoise-demo": bundledDemoArtwork("mohawk:tortoise", "1993", {
    heroImageMobilePosition: "81% -9vh",
    summary: "Open the first page of this animated fable, in English or Spanish. Follow the highlighted words or click the scenery to see the characters come to life.",
  }),
  "farm-demo": bundledDemoArtwork("scumm:farm", "1995", {
    heroImageMobilePosition: "76% -9vh",
    summary: "Visit a red barn with Buzzy, meet the farm animals, and learn about them in an illustrated glossary.",
  }),
  "airport-demo": bundledDemoArtwork("scumm:airport", "1995", {
    heroImageMobilePosition: "82% -9vh",
    summary: "Join Buzzy at the boarding gate and step inside an airplane to explore the passenger cabin.",
  }),
  "bluesbirthday-demo": bundledDemoArtwork("scumm:bluesbirthday", "1998", {
    heroImageMobilePosition: "73% -15vh",
    summary: "Search the farm with Blue and Steve for a clue about what Blue wants to eat at her birthday party.",
  }),
  "bluesabctime-demo": bundledDemoArtwork("scumm:bluesabctime", "1998", {
    heroImageMobilePosition: "68% -8vh",
    summary: "Match picture bubbles to finish a rhyme with Blue and Slippery Soap.",
  }),
  "thinkerk-demo": bundledDemoArtwork("scumm:thinkerk", "1997", {
    heroImageMobilePosition: "58% -10vh",
    summary: "Join Ben and Becky Brightly in the backyard for bird counting, hide-and-seek, and mazes.",
  }),
  "thinker1-demo": bundledDemoArtwork("scumm:thinker1", "1997", {
    heroImageMobilePosition: "55% -9vh",
    summary: "Join Ben and Becky Brightly in their activity room and put together a picture puzzle.",
  }),
  "brstorm-demo": bundledDemoArtwork("scumm:brstorm", "1993", {
    heroImageMobilePosition: "78% top",
    summary: "Fly Fatty Bear’s biplane past obstacles and collect balloons to refuel.",
  }),
  "football-demo": bundledDemoArtwork("scumm:football", "1999", {
    heroImageMobilePosition: "54% -18vh",
    summary: "Call plays for the 49ers against the Humongous Melonheads in a short exhibition game.",
  }),
  "fbear-demo": bundledDemoArtwork("scumm:fbear", "1993", {
    heroImageMobilePosition: "65% -25vh",
  }),
  "spyozon-demo": bundledDemoArtwork("scumm:spyozon", "2001", {
    heroImageMobilePosition: "60% -25vh",
    title: "Spy Fox 3: Operation Ozone (Demo)",
  }),
  "puttmoon-demo": bundledDemoArtwork("scumm:puttmoon", "1993", {
    heroImageMobilePosition: "90% -25vh",
    summary: "Explore lunar craters and their animated surprises with Putt-Putt.",
  }),
  "puttrace-demo": bundledDemoArtwork("scumm:puttrace", "1998", {
    heroImageMobilePosition: "80% -25vh",
    summary: "Take Putt-Putt and Pep for a spin around Cartown as they prepare for the big race.",
  }),
  "pajama3-demo": bundledDemoArtwork("scumm:pajama3", "2000", {
    heroImageMobilePosition: "65% -25vh",
    shortTitle: "Pajama Sam 3 (Demo)",
    summary: "Join Sam in the sweets’ jail, meet Florette and inspect clues to their escape.",
  }),
  "freddi4-demo": bundledDemoArtwork("scumm:freddi4", "1999", {
    heroImageMobilePosition: "65% -25vh",
    shortTitle: "Freddi Fish 4 (Demo)",
    summary: "Explore Briny Gulch with Freddi and Luther, follow the canyon paths and meet fast-talking wheel-nut seller Gill Barker.",
  }),
  "freddi3-demo": bundledDemoArtwork("scumm:freddi3", "1998", {
    heroImageMobilePosition: "65% -25vh",
    shortTitle: "Freddi Fish 3 (Demo)",
    summary: "Explore a tropical reef with Freddi and Luther, meet Pelican Sam and investigate a net blocking their path.",
  }),
  "lsl7-demo": bundledDemoArtwork("sci:lsl7", "1996", {
    heroImageMobilePosition: "58% -8vh",
    summary: "Join Larry aboard a luxury cruise ship, watch the original tour or jump into a playable Liar's Dice game.",
  }),
  "phantasmagoria-demo": bundledDemoArtwork("sci:phantasmagoria", "1995", {
    heroImageMobilePosition: "80% -8vh",
  }),
  "lighthouse-demo": bundledDemoArtwork("sci:lighthouse", "1996", {
    heroImageMobilePosition: "80% -8vh",
  }),
  "shivers-demo": bundledDemoArtwork("sci:shivers", "1995", {
    heroImageMobilePosition: "80% -8vh",
  }),
  "torin-demo": bundledDemoArtwork("sci:torin", "1995", {
    heroImageMobilePosition: "80% -8vh",
  }),
  "nebular-demo": bundledDemoArtwork("mads:nebular", "1992", {
    heroImageMobilePosition: "80% -8vh",
  }),
  "tucker-demo": bundledDemoArtwork("tucker:tucker", "1996", {
    heroImageMobilePosition: "83% -20vh",
    studio: "Merit Studios (Europe)",
  }),
  "scalpel-demo": bundledDemoArtwork("sherlock:scalpel", "1992", {
    heroImageMobilePosition: "82% -8vh",
    shortTitle: "Sherlock Holmes: The Serrated Scalpel (Demo)",
  }),
  "rtz-demo": bundledDemoArtwork("made:rtz", "1993", {
    heroImageMobilePosition: "78% -8vh",
    studio: "Infocom / Activision",
  }),
  "tony-demo": bundledDemoArtwork("tony:tony", "1997", {
    heroImageMobilePosition: "88% -8vh",
    shortTitle: "Tony Tough (Demo)",
    studio: "Nayma Software",
  }),
  "touche-demo": bundledDemoArtwork("touche:touche", "1995", {
    heroImageMobilePosition: "78% -8vh",
    shortTitle: "Touché (Demo)",
  }),
  "pajama2-demo": bundledDemoArtwork("scumm:pajama2", "1998", {
    heroImageMobilePosition: "75% -8vh",
    shortTitle: "Pajama Sam 2 (Demo)",
  }),
  "freddi2-demo": bundledDemoArtwork("scumm:freddi2", "1996", {
    heroImageMobilePosition: "65% -25vh",
    shortTitle: "Freddi Fish 2 (Demo)",
  }),
  "putttime-demo": bundledDemoArtwork("scumm:putttime", "1997", {
    heroImageMobilePosition: "65% -30vh",
  }),
  "puttzoo-demo": bundledDemoArtwork("scumm:puttzoo", "1995", {
    heroImageMobilePosition: "80% -30vh",
  }),
  "lol-demo": bundledDemoArtwork("kyra:lol", "1993", {
    heroImageMobilePosition: "80% -8vh",
    shortTitle: "Lands of Lore (Demo)",
  }),
  "kyra2-demo": bundledDemoArtwork("kyra:kyra2", "1993", {
    heroImageMobilePosition: "80% -8vh",
  }),
  "simon2": bundledDemoArtwork("agos:simon2", "1995", {
    heroImageMobilePosition: "80% -8vh",
    shortTitle: "Simon the Sorcerer II (Demo)",
  }),
  "simon1-demo": bundledDemoArtwork("agos:simon1", "1993", {
    heroImageMobilePosition: "80% -8vh",
  }),
  "toon-demo": bundledDemoArtwork("toon:toon", "1996", {
    heroImageMobilePosition: "80% -8vh",
  }),
  "neverhood-demo": bundledDemoArtwork("neverhood:neverhood", "1996", {
    heroImageMobilePosition: "80% -8vh",
  }),
  "spyfox-demo": bundledDemoArtwork("scumm:spyfox", "1997", {
    heroImageMobilePosition: "85% -8vh",
  }),
  "pajama-demo": bundledDemoArtwork("scumm:pajama", "1996", {
    heroImageMobilePosition: "75% -8vh",
    shortTitle: "Pajama Sam (Demo)",
  }),
  "freddi-demo": bundledDemoArtwork("scumm:freddi", "1994", {
    heroImageMobilePosition: "90% -35vh",
    shortTitle: "Freddi Fish (Demo)",
  }),
  "puttputt-demo": bundledDemoArtwork("scumm:puttputt", "1992", {
    heroImageMobilePosition: "100% -30vh",
  }),
  "technobabylon-demo": bundledDemoArtwork("ags:technobabylon", "2015", {
    heroImageMobilePosition: "80% -8vh",
  }),
  "primordia-demo": bundledDemoArtwork("ags:primordia", "2012", {
    heroImageMobilePosition: "90% -20vh",
  }),
  "geminirue-demo": bundledDemoArtwork("ags:geminirue", "2011", {
    heroImageMobilePosition: "100% top",
  }),
  "myst-demo": bundledDemoArtwork("mohawk:myst", "1993", {
    media: "CD",
    summary: "Explore the mysterious library in an interactive preview of Cyan’s island adventure.",
  }),
  "sq6-demo": bundledDemoArtwork("sci:sq6", "1995", {
    heroImageMobilePosition: "90% -20vh",
    shortTitle: "Space Quest 6 (Demo)",
    media: "CD",
    summary: "Roger Wilco faces a fresh set of puzzles in a standalone science-fiction comedy adventure.",
  }),
  "freddypharkas-demo": bundledDemoArtwork("sci:freddypharkas", "1993", {
    platform: "windows",
    media: "CD",
    summary: "Help former gunslinger Freddy Pharkas save the frontier town of Coarsegold while working as its pharmacist.",
  }),
  "gk1-demo": bundledDemoArtwork("sci:gk1", "1993", {
    summary: "Investigate mysterious murders in New Orleans as writer Gabriel Knight uncovers his family's supernatural legacy.",
  }),
  "gob3-demo": bundledDemoArtwork("gob:gob3", "1993", {
    heroImageMobilePosition: "100% top",
    summary: "Help Blount and his parrot Chump solve surreal puzzles aboard a sinking ship.",
  }),
  "gob2-demo": bundledDemoArtwork("gob:gob2", "1992", {
    heroImageMobilePosition: "80% top",
    summary: "Use Fingus and Winkle's contrasting skills to overcome obstacles and rescue a kidnapped prince.",
  }),
  "gob1-demo": bundledDemoArtwork("gob:gob1", "1991", {
    summary: "Coordinate three goblins with different abilities to solve magical puzzles and cure their king.",
  }),
  "dw-demo": bundledDemoArtwork("tinsel:dw", "1995", {
    heroImageMobilePosition: "100% top",
    summary: "Meet the inept wizard Rincewind and solve puzzles around the eccentric Unseen University.",
  }),
  "sword2-demo": bundledDemoArtwork("sword2:sword2", "1997", {
    summary: "Explore the docks as George Stobbart and follow clues in a mystery of smugglers and stolen artefacts.",
  }),
  "sword1-demo": bundledDemoArtwork("sword1:sword1", "1996", {
    summary: "Join George Stobbart and Nicole Collard as a Paris bombing leads to a conspiracy involving the Knights Templar.",
  }),
  "dig-demo": bundledDemoArtwork("scumm:dig", "1995", {
    summary: "Explore an alien world as Commander Boston Low and uncover the secrets of its ancient technology.",
  }),
  "samnmax-demo": bundledDemoArtwork("scumm:samnmax", "1993", {
    heroImageMobilePosition: "88% top",
    summary: "Join freelance police Sam and Max on a comic road trip to track down a missing carnival Bigfoot.",
  }),
  "ft-demo": bundledDemoArtwork("scumm:ft", "1995", {
    summary: "Play three segments of Ben’s adventure: the Kickstand bar, a biker road duel, and the Cavefish hideout.",
  }),
  draci: {
    ...retroGameArtwork["draci:draci"],
    studio: "NoSense",
    year: "1995",
    language: "en",
    summary: "Guide Bert, a young dragon, as he searches for his father and puts right the mischief caused by an enchanted wand.",
  },
  "atlantis-demo": {
    genre: "Point-and-click adventure",
    category: "Adventure",
    studio: "LucasArts",
    year: "1992",
    language: "en",
    summary: "Join Indiana Jones in a race to uncover the lost city of Atlantis before a Nazi expedition.",
    posterImage: retroGameArtwork["scumm:atlantis"].posterImage,
    heroImage: retroGameArtwork["scumm:atlantis"].heroImage,
    ...bundledGameplayGallery("indiana-jones-and-the-fate-of-atlantis-demo", "English DOS interactive demo", [
      "Thera harbor", "Hillside village", "Thera mountains",
    ]),
  },
  "comi-demo": {
    genre: retroGameArtwork["scumm:comi"].genre,
    category: retroGameArtwork["scumm:comi"].category,
    studio: "LucasArts",
    year: "1997",
    language: "en",
    summary: "Help Guybrush Threepwood escape a pirate ship using wit, improvised tools, and unlikely allies.",
    posterImage: retroGameArtwork["scumm:comi"].posterImage,
    heroImage: retroGameArtwork["scumm:comi"].heroImage,
    heroImagePosition: retroGameArtwork["scumm:comi"].heroImagePosition,
    ...bundledGameplayGallery("the-curse-of-monkey-island-demo", "English Windows small demo", [
      "Opening scene in the ship’s hold", "Cannon verb coin", "Guybrush’s inventory",
    ], "webp"),
  },
  ...Object.fromEntries([
    ["teenagent:teenagent", "1995"],
    ["hugo:hugo1", "1990"],
    ["hugo:hugo2", "1991"],
    ["hugo:hugo3", "1992"],
  ].map(([familyId, year]) => {
    const { title, ...artwork } = retroGameArtwork[familyId];
    return [`${familyId.split(":")[1]}-demo`, {
      ...artwork,
      year,
      language: "en",
      badge: "Shareware",
    }];
  })),
  "pegasus-demo": bundledDemoArtwork("pegasus:pegasus", "1997"),
  "castlemaster-demo": {
    genre: "First-person fantasy adventure",
    category: "Fantasy",
    studio: "Incentive Software",
    year: "1990",
    language: "en",
    summary: "Explore the first level of Castle Eternity and search for your captive twin.",
    heroImage: "/launcher/castle-master-scummweb-generated-2026-11-09-r1-hero.webp",
    posterImage: "/launcher/castle-master-scummweb-generated-2026-11-09-r1-cover.webp",
    screenshots: [
      "/launcher/castle-master-demo-wilderness.webp",
      "/launcher/castle-master-demo-gatehouse.webp",
      "/launcher/castle-master-demo-courtyard.png",
    ],
    sources: {
      screenshots: ["Wilderness outside Castle Eternity", "Gatehouse", "Courtyard"].map((scene) => ({
        kind: "gameplay",
        page: "https://scummweb.tsilva.eu/castle-master-demo/play",
        edition: "English DOS playable demo",
        scene,
        credit: "Original gameplay captured in ScummWEB",
      })),
    },
  },
  "qfi-demo": {
    genre: "Adventure RPG",
    category: "Role-playing",
    studio: "Infamous Quests",
    year: "2014",
    language: "en",
    summary: "Explore the Valley of Krasna as Mr. Roehm, an adventurer with a checkered past.",
    heroImage: "/launcher/quest-for-infamy-scummweb-generated-2026-11-09-r1-hero.webp",
    posterImage: "/launcher/quest-for-infamy-scummweb-generated-2026-11-09-r1-cover.webp",
    screenshots: [
      "/launcher/quest-for-infamy-shot-1.webp",
      "/launcher/quest-for-infamy-shot-2.webp",
      "/launcher/quest-for-infamy-shot-3.webp",
    ],
    sources: {
      screenshots: [
        "https://images.launchbox-app.com/480c8da8-2a29-4728-a325-577afdf0cbff.jpg",
        "https://images.launchbox-app.com/f7c743e8-5933-442c-8f73-c88efdc7095c.jpg",
        "https://images.launchbox-app.com/319816ea-dd26-479e-b58a-b70d741fd728.jpg",
      ].map((url) => ({
        kind: "gameplay",
        url,
        page: "https://gamesdb.launchbox-app.com/games/images/79875-quest-for-infamy",
        credit: "LaunchBox Games Database",
      })),
    },
  },
  "grim-demo": {
    genre: "Noir comedy adventure",
    category: "Mystery & thriller",
    studio: "LucasArts",
    year: "1998",
    language: "en",
    summary: "Meet travel agent Manny Calavera and explore the Land of the Dead in a noir comedy adventure.",
    ...bundledArtworkByTarget["grim-demo"],
  },
  "monkey4-demo": {
    genre: "Pirate comedy adventure",
    category: "Comedy",
    studio: "LucasArts",
    year: "2000",
    language: "en",
    summary: "Help Guybrush Threepwood and Elaine Marley stop a plot to take over the Caribbean.",
    ...bundledArtworkByTarget["monkey4-demo"],
  },
  ...Object.fromEntries([
    ["zork1", "1980", "Explore the Great Underground Empire, starting outside a white house."],
    ["zork2", "1981", "Explore the wizard’s domain and unravel the puzzles of Frobozz."],
    ["zork3", "1982", "Face the final trials of the Great Underground Empire and seek the Dungeon Master."],
  ].map(([target, year, summary]) => [target, {
    genre: "Text adventure",
    category: "Adventure",
    studio: "Infocom",
    language: "en",
    year,
    summary: `${summary} Type commands to play.`,
    ...bundledArtworkByTarget[target],
  }])),
  soltys: { ...retroGameArtwork["cge:soltys"], year: "1995" },
  hires1: { ...retroGameArtwork["adl:hires1"], year: "1980" },
  got: { ...retroGameArtwork["got:got"], year: "1993" },
  ...Object.fromEntries(importedAdventureGames.map(({ target, engineId = "scumm", studio, year, summary, genre, category }) => [target, {
    eyebrow: `${studio} Adventure`,
    genre: retroGameArtwork[`${engineId}:${target}`]?.genre || genre || "Graphic adventure",
    category: retroGameArtwork[`${engineId}:${target}`]?.category || category || "Adventure",
    studio,
    year,
    summary,
    heroImage: retroGameArtwork[`${engineId}:${target}`]?.heroImage ?? bundledArtworkByTarget[`${target}-demo`]?.heroImage,
    posterImage: retroGameArtwork[`${engineId}:${target}`]?.posterImage ?? bundledArtworkByTarget[`${target}-demo`]?.posterImage,
    screenshots: retroGameArtwork[`${engineId}:${target}`]?.screenshots ?? [],
  }])),
  atlantis: {
    eyebrow: "LucasArts Adventure",
    summary: "Indy and Sophia Hapgood race to find Atlantis in an original globetrotting adventure.",
    genre: retroGameArtwork["scumm:atlantis"].genre,
    category: retroGameArtwork["scumm:atlantis"].category,
    studio: "LucasArts",
    year: "1992",
    posterImage: retroGameArtwork["scumm:atlantis"].posterImage,
    screenshots: retroGameArtwork["scumm:atlantis"].screenshots,
  },
  indy3: {
    eyebrow: "Lucasfilm Games Adventure",
    summary: "Follow Indy and his father on the search for the Holy Grail in the graphic adventure based on the film.",
    genre: retroGameArtwork["scumm:indy3"].genre,
    category: retroGameArtwork["scumm:indy3"].category,
    studio: "Lucasfilm Games",
    year: "1989",
    posterImage: retroGameArtwork["scumm:indy3"].posterImage,
    screenshots: retroGameArtwork["scumm:indy3"].screenshots,
  },
  sfinx: {
    eyebrow: "L.K. Avalon",
    summary: "Switch between two young adventurers and solve puzzles in a colorful world of comic mishaps.",
    genre: "Comedy adventure",
    category: "Comedy",
    studio: "L.K. Avalon",
    year: "1997",
    heroImage: "/launcher/sfinx-scummweb-generated-2026-11-05-r1-hero.webp",
    heroImagePosition: "80% 38%",
    posterImage: "/launcher/sfinx-scummweb-generated-2026-11-05-r1-cover.webp",
    screenshots: numberedScreenshots("sfinx", 3, "webp"),
  },
  "monkey-demo": {
    eyebrow: "Lucasfilm Games Demo",
    mobileSummary: "Explore Mêlée Island as aspiring pirate Guybrush Threepwood.",
    summary:
      "Explore Mêlée Island as aspiring pirate Guybrush Threepwood and meet its eccentric inhabitants.",
    genre: retroGameArtwork["scumm:monkey"].genre,
    category: retroGameArtwork["scumm:monkey"].category,
    studio: "Lucasfilm Games",
    year: "1990",
    badge: "English DOS EGA demo",
    tag: "Playable Demo",
    ...featuredClassicArtwork("monkey-demo", { heroAsLandscape: true }),
    screenshots: numberedScreenshots("monkey-demo"),
    tone: "tone-default",
  },
  sky: {
    eyebrow: "Featured Classic",
    mobileSummary: "Escape a towering dystopian city in this classic cyberpunk adventure.",
    summary:
      "Escape Union City as Robert Foster and uncover the secrets behind its oppressive rule.",
    genre: "Cyberpunk adventure",
    category: "Science fiction",
    studio: "Revolution Software",
    year: "1994",
    badge: "CD Release",
    tag: "Industrial noir",
    ...featuredClassicArtwork("sky", { coverRevision: 2 }),
    screenshots: [
      "/launcher/bass-gameplay-shot-walkway.png",
      "/launcher/bass-gameplay-shot-travelco.png",
      "/launcher/bass-gameplay-shot-garden.png",
    ],
    sources: {
      screenshots: [2, 4, 5].map((number) => ({
        kind: "gameplay",
        url: `https://www.scummvm.org/data/screenshots/sky/sky/sky_dos_en_1_${number}_full.png`,
        page: "https://www.scummvm.org/screenshots/revolution/sky:sky/",
      })),
    },
    tone: "tone-sky",
  },
  "dreamweb-cd": {
    eyebrow: "Night Shift Pick",
    mobileSummary: "Uncover a sinister cult in a rain-soaked city of the future.",
    summary:
      "Follow bartender Ryan through a dystopian city as disturbing dreams draw him into a deadly mission.",
    genre: "Noir thriller",
    category: "Mystery & thriller",
    studio: "Empire Interactive",
    year: "1994",
    badge: "CD Edition",
    tag: "Rain-soaked dystopia",
    ...featuredClassicArtwork("dreamweb"),
    screenshots: numberedScreenshots("dreamweb"),
    tone: "tone-dreamweb",
  },
  queen: {
    eyebrow: "Jungle Matinee",
    mobileSummary: "Join a pulp pilot on a comic adventure through the Amazon.",
    summary:
      "Pilot Joe King crashes in the Amazon and becomes entangled in a mad scientist's plot.",
    genre: "Comic adventure",
    category: "Comedy",
    studio: "Interactive Binary Illusions",
    year: "1995",
    badge: "Talkie CD",
    tag: "Pulp expedition",
    ...featuredClassicArtwork("queen"),
    screenshots: numberedScreenshots("queen"),
    tone: "tone-default",
  },
  lure: {
    eyebrow: "Castle Intrigue",
    mobileSummary: "Explore a troubled kingdom and outwit the forces threatening its people.",
    summary:
      "Help Diermot escape captivity and oppose the sorceress Selena in the village of Turnvale.",
    genre: "Fantasy adventure",
    category: "Fantasy",
    studio: "Revolution Software",
    year: "1992",
    badge: "Freeware VGA",
    tag: "Castle conspiracy",
    ...featuredClassicArtwork("lure"),
    screenshots: retroGameArtwork["lure:lure"].screenshots,
    tone: "tone-default",
  },
  drascula: {
    eyebrow: "Vampire Farce",
    mobileSummary: "Take on a cartoon vampire in a point-and-click comedy full of B-movie antics.",
    summary:
      "Help John Hacker rescue Billie Jean from Count Drascula in a vampire comedy.",
    genre: "Comedy horror adventure",
    category: "Horror",
    studio: "Alcachofa Soft",
    year: "1996",
    badge: "English Freeware",
    tag: "Spanish cult comedy",
    ...featuredClassicArtwork("drascula"),
    screenshots: retroGameArtwork["drascula:drascula"].screenshots,
    tone: "tone-default",
  },
  "nippon-amiga": {
    eyebrow: "Heist Fever Dream",
    mobileSummary: "Follow three unlikely crooks through a colorful caper full of bad luck.",
    summary:
      "Switch between three unlikely crooks as their separate jobs collide in a Japanese heist.",
    genre: "Comedy caper adventure",
    category: "Comedy",
    studio: "Dynabyte",
    year: "1992",
    badge: "Amiga Freeware",
    tag: "Multi-hero heist",
    ...featuredClassicArtwork("nippon"),
    screenshots: retroGameArtwork["parallaction:nippon"].screenshots,
    tone: "tone-default",
  },
  sword25: {
    eyebrow: "Fan Sequel Spotlight",
    mobileSummary: "Join George and Nico to investigate a new conspiracy in Paris.",
    mobileBadge: "Fan game",
    summary:
      "Reunite George and Nico in Paris to investigate a new conspiracy.",
    genre: "Conspiracy adventure",
    category: "Mystery & thriller",
    studio: "mindFactory",
    year: "2008",
    badge: "Freeware Fan Game",
    tag: "Templar return",
    ...featuredClassicArtwork("sword25"),
    screenshots: numberedScreenshots("sword25"),
    tone: "tone-default",
  },
};

const defaultArt = {
  genre: "ScummVM adventure",
  category: null,
  studio: "ScummVM Runtime",
  year: null,
  badge: null,
  tag: "Ready to launch",
  screenshots: [],
  tone: "tone-default",
};

export function getGamePresentation(game, importedArt) {
  const art = { ...defaultArt, ...artByTarget[game.target], ...importedArt };
  const screenshots = art.screenshots.map(getVersionedSiteAssetPath);

  return {
    ...game,
    ...art,
    eyebrow: art.eyebrow || art.genre,
    familyId: game.familyId || (game.engineId && (game.gameId || game.target)
      ? `${game.engineId}:${game.gameId || game.target}` : null),
    infoHref: game.readmeHref ? (getPublicReleaseUrl(game.readmeHref) ?? game.readmeHref) : null,
    screenshots,
    summary:
      art.summary ||
      `Explore ${game.displayTitle} on its dedicated ScummWEB page, then launch the configured target in one click.`,
    heroImagePosition: art.heroImagePosition || undefined,
    heroImageMobile: art.heroImageMobile
      ? getVersionedSiteAssetPath(art.heroImageMobile)
      : undefined,
    heroImage: getVersionedSiteAssetPath(
      art.heroImage || screenshots[1] || screenshots[0] || ""
    ),
    landscapeImage: getVersionedSiteAssetPath(art.landscapeImage || screenshots[0] || ""),
    posterImage: getVersionedSiteAssetPath(
      art.posterImage || screenshots[screenshots.length - 1] || screenshots[0] || ""
    ),
    spotlightImage: getVersionedSiteAssetPath(
      art.spotlightImage || art.landscapeImage || art.posterImage || screenshots[0] || ""
    ),
  };
}

function getImportedAdventurePresentation(target, title, variant, engineId = "scumm") {
  const metadata = retroGameArtwork[`${engineId}:${target}`];
  const platform = /\bamiga\b/i.test(variant) ? "Amiga" : /\bdos\b/i.test(variant) ? "DOS"
    : /\bwindows\b/i.test(variant) ? "Windows" : undefined;
  const edition = /\bcd\b/i.test(variant) ? "CD" : undefined;
  const demo = /\bdemo\b/i.test(variant) ? " (Demo)" : "";
  const labels = [...variant.matchAll(/\(([^()]+)\)/g)].map(([, label]) => label);
  return {
    ...getGamePresentation({ target, displayTitle: title + demo, engineId }, metadata && {
      heroImage: metadata.heroImage,
      heroImagePosition: metadata.heroImagePosition,
      heroImageMobilePosition: metadata.heroImageMobilePosition,
      summary: metadata.summary,
      studio: metadata.studio,
      genre: metadata.genre,
      category: metadata.category,
    }),
    platform,
    edition,
    badge: labels.join(" · ") || "Local game",
  };
}

const normalizeImportedTitle = (title) => title.toLowerCase().replace(/[:\s-]+/g, " ").trim();

export function getRecognizedGamePresentations() {
  return [
    ...Object.entries(retroGameArtwork).map(([familyId, record]) => {
      const [engineId, target] = familyId.split(":");
      return getGamePresentation({
        familyId, target, engineId: engineId === "local" ? "scumm" : engineId,
        displayTitle: record.title,
      }, record);
    }),
    ...importedAdventureGames.filter(({ engineId }) => engineId === "grim")
      .map(({ target, engineId, titles }) => getGamePresentation({ target, engineId, displayTitle: titles[0] })),
    getGamePresentation({ target: "sfinx", engineId: "cge2", displayTitle: "Sfinx" }),
  ];
}
const splitImportedEdition = (name) => /^(.+?)((?:\s+\([^()]+\))*)$/.exec(name);
const retroByEdition = new Map();
const retroByTitle = new Map();
for (const [id, record] of Object.entries(retroGameArtwork)) {
  const game = { id, ...record };
  for (const alias of [record.title, ...record.aliases]) {
    const edition = normalizeImportedTitle(alias);
    const existingEdition = retroByEdition.get(edition);
    // A shared canonical title is ambiguous even in the exact-alias index.
    retroByEdition.set(edition, existingEdition === undefined || existingEdition === game ? game : null);
    const title = normalizeImportedTitle(splitImportedEdition(alias)[1]);
    const existing = retroByTitle.get(title);
    retroByTitle.set(title, existing === undefined || existing === game ? game : null);
  }
}

export function getImportedGamePresentation(filename) {
  const archive = /^(.+?)((?:\s+\([^()]+\))*)\.(?:zip|iso)$/i.exec(filename);
  const indy = archive && /^indiana jones and the (fate of atlantis|last crusade)(?:[: -]+the graphic adventure)?$/i.exec(archive[1]);
  if (indy && !/\baction game\b/i.test(archive[2])) {
    const atlantis = indy[1].toLowerCase() === "fate of atlantis";
    return getImportedAdventurePresentation(
      atlantis ? "atlantis" : "indy3",
      `Indiana Jones and the ${atlantis ? "Fate of Atlantis" : "Last Crusade"}`,
      archive[2]
    );
  }

  if (archive) {
    const title = normalizeImportedTitle(archive[1]);
    const game = importedAdventureGames.find(({ titles }) =>
      titles.some((alias) => normalizeImportedTitle(alias) === title)
    );
    if (game) return getImportedAdventurePresentation(game.target, game.titles[0], archive[2], game.engineId);

    const retro = retroByEdition.get(normalizeImportedTitle(archive[1] + archive[2])) ?? retroByTitle.get(title);
    if (retro) {
      const labels = [...archive[2].matchAll(/\(([^()]+)\)/g)].map(([, label]) => label);
      const demo = /\bdemo\b/i.test(archive[2]) && !/\(Demo\)$/i.test(retro.title);
      const [engineId, target] = retro.id.split(":");
      return {
        ...getGamePresentation({
          target,
          familyId: retro.id,
          engineId: engineId === "local" ? "scumm" : engineId,
          displayTitle: retro.title + (demo ? " (Demo)" : ""),
        }, {
          heroImage: retro.heroImage,
          heroImagePosition: retro.heroImagePosition,
          heroImageMobilePosition: retro.heroImageMobilePosition,
          posterImage: retro.posterImage,
          posterImagePosition: retro.posterImagePosition,
          squarePoster: retro.squarePoster,
          screenshots: retro.screenshots,
          summary: retro.summary,
          studio: retro.studio,
          genre: retro.genre,
          category: retro.category,
          editionLabel: retro.editionLabel,
        }),
        badge: labels.join(" · ") || "Local game",
      };
    }
  }

  const sfinx = /^sfinx(?:-(en|pl|de))?(?:-v(\d+(?:\.\d+)*))?\.(?:zip|iso)$/i.exec(filename);
  const labeledSfinx = /^sfinx v(\d+(?:\.\d+)*) \(DOS, (English|Polish|German)\)\.(?:zip|iso)$/i.exec(filename);
  if (!sfinx && !labeledSfinx) return null;

  const languages = { en: "English", pl: "Polish", de: "German" };
  const language = labeledSfinx
    ? Object.values(languages).find((name) => name.toLowerCase() === labeledSfinx[2].toLowerCase())
    : languages[sfinx[1]?.toLowerCase()];
  const version = sfinx?.[2] ?? labeledSfinx?.[1];
  const edition = version ? `v${version}` : null;
  return {
    ...getGamePresentation({ target: "sfinx", displayTitle: "Sfinx", engineId: "cge2" }),
    platform: "DOS",
    language,
    edition,
    badge: ["DOS", language, edition].filter(Boolean).join(" · "),
  };
}

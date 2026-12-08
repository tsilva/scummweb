"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { readRemoteGameArchive } from "../../../game-bucket.mjs";
import { readGameSources } from "../../../game-sources.mjs";
import { GAME_LOADING_STATUS } from "../../../game-loading-status.mjs";
import { selectGameArchive } from "../../../local-game-archive.mjs";
import { loadSharedCatalog } from "../../../home-shell/shared-catalog.mjs";

export default function BucketPlayFrame({ game, officialUrl, catalogUrl }) {
  const router = useRouter();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    async function restore() {
      const { playerCatalog } = await loadSharedCatalog(catalogUrl);
      if (!active) return;
      const sources = await readGameSources(playerCatalog, officialUrl);
      if (!active) return;
      const source = sources.find((source) => source.url && source.target === game.target);
      if (source) {
        // Old bucket bookmarks used the default save folder. Keep it for this launch.
        selectGameArchive((signal, onProgress) => readRemoteGameArchive(source.url, { signal, onProgress }),
          { ...game, skipIntro: null, cachedArchiveUrl: source.url });
      }
      router.replace(`${game.playHref}${window.location.hash}`);
    }
    restore().catch(() => { if (active) setError("Could not load the game catalog or saved games."); });
    return () => { active = false; };
  }, [game, catalogUrl, officialUrl, router]);
  return <p className="page-shell" role="status">{error || GAME_LOADING_STATUS}
    {error && <> <a href={game.href}>Return to game</a></>}
  </p>;
}

import LocalPlayFrame from "./local-play-frame";
import { getGameLibrary } from "../../game-library";
import GameStorageGate from "../../game-player/GameStorageGate";

export const metadata = {
  title: "Play a game | ScummWEB",
  robots: { index: false, follow: false },
};

export default function LocalPlayPage() {
  return (
    <main className="game-route-page">
      <GameStorageGate>
        <LocalPlayFrame catalog={getGameLibrary().games} />
      </GameStorageGate>
    </main>
  );
}

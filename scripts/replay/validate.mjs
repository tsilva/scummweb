import { validateBlocks } from "./headless-trace.mjs";
import { validScanCode } from '../../agent-backbone/src/gestures.js';
import { createEngineInput } from "../../web-shell/engine-input.mjs";

const int = (v, min, max) => Number.isSafeInteger(v) && v >= min && v <= max;

// Bound everything passed to SDL before creating the worker. A worker is an
// isolation boundary for game state, not a sandbox for untrusted submissions.
export function validate(recording, identity) {
  const { tick, commands, input, checks, display } = recording;
  // A headless trial can end before the first SDL command. Some games
  // position the pointer at startup, producing native motion packets.
  const noCommands = recording.source === "headless-v1" && commands?.length === 0;
  if ((!noCommands && !commands?.length) || !int(tick, 1, 200000) ||
      !Array.isArray(checks) || checks.length !== tick ||
      !Array.isArray(commands) || commands.length > 100000 ||
      !/^[0-9a-f]{64}$/.test(recording.digest))
    throw Error("Incomplete recording");
  if (input?.version === 2 && recording.source === "headless-v1") {
    validateBlocks(input, identity, noCommands);
    const last = checks.at(-1);
    if (input.polls !== last?.[2] || input.reads !== last?.[3]) throw Error("Incomplete native trace");
  } else {
    if (!input?.clock?.length || (!noCommands && !input.events?.length)) throw Error("Incomplete recording");
    createEngineInput({ replay: input, identity });
    if (noCommands && input.events.some(row => row[1] !== 3)) throw Error("Unexpected input without SDL commands");
  }
  if (display && (!["width", "height", "innerWidth", "innerHeight", "cssWidth", "cssHeight"]
      .every(key => int(display[key], 1, 16384)) || !Number.isFinite(display.ratio) ||
      display.ratio < 0.25 || display.ratio > 8)) throw Error("Invalid display");
  for (const [i, point] of checks.entries()) {
    if (!Array.isArray(point) || point.length !== 9 || point[0] !== i + 1 ||
        !point.every(Number.isSafeInteger)) throw Error("Invalid checkpoint");
  }
  let previous = 1;
  for (const row of commands) {
    if (!Array.isArray(row) || row.length !== 4) throw Error("Invalid SDL command");
    const [step, kind, x, y] = row;
    if (!int(step, previous, 100000000) || !(
      (kind === "key" && validScanCode(x) && int(y, 0, 1)) ||
      (kind === "button" && int(x, 1, 5) && int(y, 0, 1)) ||
      (kind === "move" && int(x, 0, 32767) && int(y, 0, 32767))
    )) throw Error("Invalid SDL input");
    previous = step;
  }
}

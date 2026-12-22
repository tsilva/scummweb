// The native packet is a borrowed int32 view valid only inside one poll.
// [type, key, ascii, flags, repeat, x, y, dx, dy, customAction]
export function createEngineInput({ replay, identity } = {}) {
  const maxEvents = 100000;
  const maxPolls = 100000000;
  const maxRuns = 1000000;
  const keys = new Set([1, 2]);
  const mouse = new Set([3, 4, 5, 6, 7, 8, 9, 13, 14, 30, 31, 32, 33]);
  const actions = new Set([20, 21]);
  const local = new Set([0, 11, 35, 36, 37]); // empty, screen, devices, focus
  const allowed = type => keys.has(type) || mouse.has(type) || actions.has(type);
  const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
  let polls = 0, index = 0, reads = 0, run = 0, error = null;
  let events = [], clock = [];
  if (typeof identity !== "string" || !identity || identity.length > 256)
    throw new Error("Missing input trace identity");

  if (replay !== undefined) {
    if (!replay || replay.version !== 1 || replay.identity !== identity || replay.error !== null ||
        !integer(replay.polls, 1, maxPolls) || !Array.isArray(replay.events) ||
        replay.events.length > maxEvents || !Array.isArray(replay.clock) ||
        replay.clock.length > maxRuns)
      throw new Error("Invalid or incompatible engine trace");
    let last = 0;
    for (const row of replay.events) {
      if (!Array.isArray(row) || row.length !== 11 || !integer(row[0], last + 1, replay.polls) ||
          !allowed(row[1]) || !integer(row[2], 0, 65535) || !integer(row[3], 0, 65535) ||
          !integer(row[4], 0, 255) || !integer(row[5], 0, 1) ||
          ![6, 7, 8, 9].every(i => integer(row[i], -32768, 32767)) ||
          !integer(row[10], -2147483648, 2147483647))
        throw new Error("Invalid engine input packet");
      last = row[0];
      events.push(row.slice());
    }
    let previous = -1;
    for (const pair of replay.clock) {
      if (!Array.isArray(pair) || pair.length !== 2 ||
          !integer(pair[0], previous + 1, 0xffffffff) || !integer(pair[1], 1, maxPolls))
        throw new Error("Invalid engine clock");
      previous = pair[0];
      clock.push(pair.slice());
    }
  }

  function poll(packet) {
    if (error) return false;
    if (++polls > maxPolls) {
      error = "poll limit";
      return false;
    }
    const type = packet[0];
    if (!local.has(type) && !allowed(type)) {
      if (replay) throw new Error("Unsupported replay event");
      error = "unsupported event " + type;
      return false;
    }
    if (!replay) {
      if (!allowed(type)) return false;
      if (events.length === maxEvents) error = "input limit";
      else events.push([polls, ...packet]);
      return false;
    }
    if (polls > replay.polls) throw new Error("Engine polled beyond recording");
    const next = events[index];
    if (next && next[0] === polls) {
      if (type !== 0 && !allowed(type)) throw new Error("System event at recorded input poll");
      for (let i = 0; i < 10; ++i) packet[i] = next[i + 1];
      index++;
      return true;
    }
    // Discard host-generated mouse/key events in the isolated replay instance.
    if (allowed(type)) {
      packet.fill(0);
      return true;
    }
    return false;
  }

  function millis(value) {
    if (replay) {
      const pair = clock[run];
      if (!pair) throw new Error("Engine read beyond recorded clock");
      if (++reads === pair[1]) {
        reads = 0;
        run++;
      }
      return pair[0];
    }
    if (error) return value;
    const prev = clock.at(-1);
    if (!integer(value, prev?.[0] ?? 0, 0xffffffff)) error = "invalid clock";
    else if (prev?.[0] === value) {
      if (++prev[1] > maxPolls) error = "clock read limit";
    } else if (clock.length === maxRuns) error = "clock limit";
    else clock.push([value, 1]);
    return value;
  }

  function snapshot() {
    if (replay) throw new Error("Cannot record during replay");
    return { version: 1, identity, polls, events: events.map(row => row.slice()),
      clock: clock.map(pair => pair.slice()), error };
  }

  function verify() {
    if (!replay || error || polls !== replay.polls || index !== events.length || run !== clock.length || reads)
      throw new Error("Incomplete engine replay");
  }

  return { poll, millis, snapshot, verify };
}

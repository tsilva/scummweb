import { createHash } from "node:crypto";
import { deflateSync, inflateSync } from "node:zlib";
import { createEngineInput } from "../../web-shell/engine-input.mjs";

// Same UTF-8 bytes as lines.join("\n"), including no final separator.
export function historyDigest() {
  const hash = createHash("sha256");
  let first = true;
  return {
    push(line) {
      if (!first) hash.update("\n");
      first = false;
      hash.update(line);
    },
    digest: () => hash.digest("hex")
  };
}

// Partition by native calls, independent of turn boundaries or video sampling.
// Each block restarts poll ordinals at one. Clock values stay absolute.
const callsPerBlock = 16384;
const maxBlocks = 8192;
const maxEncoded = 16 * 1024 * 1024;
const invalid = () => { throw Error("Invalid headless input block"); };

function unpack(block) {
  if (typeof block !== "string" || block.length > 3 * 1024 * 1024) invalid();
  const bytes = Buffer.from(block, "base64");
  if (bytes.toString("base64") !== block) invalid();
  const { buffer, engine } = inflateSync(bytes, { maxOutputLength: 2 * 1024 * 1024, info: true });
  if (engine.bytesWritten !== bytes.length) invalid();
  return buffer.toString();
}

export function validateBlocks(input, identity, noCommands) {
  if (input.identity !== identity || input.error !== null || !Array.isArray(input.blocks) ||
      !input.blocks.length || input.blocks.length > maxBlocks) invalid();
  let polls = 0, reads = 0, events = 0, previous = 0, size = 0;
  for (const [i, block] of input.blocks.entries()) {
    if ((size += block?.length) > maxEncoded) invalid();
    const [count, clock, packets] = JSON.parse(unpack(block));
    if (!Number.isSafeInteger(count) || count < 0 || count > callsPerBlock ||
        !Array.isArray(packets) || packets.length > count ||
        !Array.isArray(clock) || clock.length > callsPerBlock) invalid();
    // Reuse the native packet allowlist and field ranges. A block can
    // contain only time reads, even though a full trace requires polls.
    createEngineInput({ identity, replay: { version: 1, identity, error: null,
      polls: Math.max(1, count), clock, events: packets } });
    if (noCommands && packets.some(row => row[1] !== 3)) invalid();
    let calls = count;
    for (const [ms, n] of clock) {
      if (ms < previous) invalid();
      previous = ms;
      calls += n;
      reads += n;
    }
    if (!calls || calls > callsPerBlock || (i < input.blocks.length - 1 && calls !== callsPerBlock)) invalid();
    polls += count;
    events += packets.length;
  }
  if (!polls || !reads || (!noCommands && !events) || polls !== input.polls ||
      reads !== input.reads || events !== input.eventCount) invalid();
}

// Only one native block is expanded at a time. Return completed blocks to
// the parent for durable checkpoints, retaining compressed data for export.
export function headlessTrace(identity, expected) {
  const blocks = [];
  let part = createEngineInput({ identity });
  let error = null;
  let calls = 0, polls = 0, reads = 0, eventCount = 0, size = 0, sent = 0;
  function flush() {
    if (!calls) return;
    const input = part.snapshot();
    calls = 0;
    part = createEngineInput({ identity });
    if (input.error) {
      error = input.error;
      return;
    }
    const raw = JSON.stringify([input.polls, input.clock, input.events]);
    let block;
    if (expected) {
      // Compare native values, independent of the installed zlib version.
      block = expected.blocks[blocks.length];
      if (unpack(block) !== raw) throw Error("Native event or clock mismatch");
    } else block = deflateSync(raw).toString("base64");
    if (blocks.length >= maxBlocks || (size += block.length) > maxEncoded) {
      error = "Headless input storage limit";
      return;
    }
    blocks.push(block);
    eventCount += input.events.length;
  }
  return {
    millis(value) {
      if (error) return value;
      reads++;
      part.millis(value);
      if (++calls === callsPerBlock) flush();
      return value;
    },
    poll(packet) {
      if (error) return false;
      polls++;
      const changed = part.poll(packet);
      if (++calls === callsPerBlock) flush();
      return changed;
    },
    checkpoint() {
      const completed = blocks.slice(sent);
      sent = blocks.length;
      return { blocks: completed, traceFailed: Boolean(error) };
    },
    snapshot() {
      flush();
      if (error) throw Error("Native trace: " + error);
      return { version: 2, identity, polls, reads, eventCount, blocks, error: null };
    }
  };
}

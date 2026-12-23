import { createHash } from 'node:crypto';

// Fingerprint the live prefix without ending the engine or copying the
// growing final recording. Step numbers use the replay host's SDL schedule.
// Keep native telemetry and borrowed poll packets inside the worker.
export function replayWitness(identity) {
  const hash = createHash('sha256').update(identity);
  let step = 0, polls = 0, lastClock, reads = 0, previous;
  const commands = [];
  const add = row => hash.update(JSON.stringify(row) + '\n');
  function flush() {
    if (reads) add(['clock', lastClock, reads]);
    reads = 0;
  }
  return {
    clock(ms) {
      if (ms !== lastClock) flush();
      lastClock = ms;
      reads++;
      return ms;
    },
    poll(packet) {
      flush();
      polls++;
      if (packet[0]) add(['poll', polls, ...packet]);
    },
    step(inputs) {
      step++;
      for (const input of inputs) {
        const command = [step, ...input];
        commands.push(command);
        add(command);
      }
    },
    tick(host) {
      flush();
      const state = host.__scummwebGameTelemetry;
      add(['tick', host.performance.now(), step, polls, previous === state ? null : state,
        host.__scummwebEvaluationEvents, host.__scummwebEvaluationGameVariableEvents]);
      previous = state;
    },
    freeze() {
      return { identity, commands: commands.splice(0), digest: hash.copy().digest('hex') };
    }
  };
}

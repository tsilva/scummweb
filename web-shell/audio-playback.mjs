export function createScheduledAudioOutput(scope, context, frames, channels) {
  if (!context.createBufferSource || !context.createGain) return undefined;

  const gain = context.createGain();
  const sources = new Set();
  const startDelay = Math.ceil(context.sampleRate * 0.012);
  const lookAhead = Math.ceil(context.sampleRate * 0.145);
  let nextFrame;
  let connected = false;

  function updateClock() {
    const now = Math.ceil(context.currentTime * context.sampleRate);
    if (nextFrame === undefined || nextFrame < now) nextFrame = now + startDelay;
    return now;
  }

  const output = {
    onaudioprocess: null,
    connect(destination) {
      gain.connect(destination);
      connected = true;
      scope.__scummwebAudioOutput = output;
      output.setVolume(scope.__scummwebPlayerVolume ?? 1);
      scope.addEventListener("pagehide", output.disconnect, { once: true });
    },
    disconnect() {
      if (!connected) return;
      connected = false;
      for (const source of sources) source.stop();
      sources.clear();
      gain.disconnect();
      if (scope.__scummwebAudioOutput === output) delete scope.__scummwebAudioOutput;
      scope.removeEventListener("pagehide", output.disconnect);
    },
    setVolume(volume) {
      gain.gain.value = volume;
    },
    demand() {
      // SDL still supplies its silent callback while the context needs a gesture.
      if (!connected || context.state !== "running" || !output.onaudioprocess) return -1;
      const now = updateClock();
      return Math.max(0, Math.min(4, Math.ceil((now + lookAhead - nextFrame) / frames)));
    },
    enqueue() {
      if (output.demand() <= 0) return false;
      const outputBuffer = context.createBuffer(channels, frames, context.sampleRate);
      output.onaudioprocess({ outputBuffer });
      const source = context.createBufferSource();
      source.buffer = outputBuffer;
      source.connect(gain);
      sources.add(source);
      source.onended = () => sources.delete(source);
      source.start(nextFrame / context.sampleRate);
      nextFrame += frames;
      return true;
    },
  };
  return output;
}

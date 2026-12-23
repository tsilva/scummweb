import { encodeFrame } from './headless-frame.js';

// One writer. Read only while the live worker is parked. Consecutive
// identical samples share their pixels but keep their actual tick times.
const interval = 125, windowMs = 60_000;
const slots = windowMs / interval + 2; // include the sample before the left edge

function same(a, b) {
  if (!a || a.width !== b.width || a.height !== b.height) return false;
  return b.rgb ? a.rgb && a.rgb.equals(b.rgb) :
    a.indices && a.indices.equals(b.indices) && a.palette.equals(b.palette);
}

function copy(data, old) {
  if (old?.length !== data.length) return Buffer.from(data);
  data.copy(old);
  return old;
}

export function frameHistory(maxBytes = 64 * 1024 * 1024) {
  const ring = new Array(slots);
  let oldest = 0, count = 0, next = 0, bytes = 0, now = 0;
  const at = i => ring[(oldest + i) % slots];
  function sample(ms, surface) {
    now = ms;
    if (ms < next) return;
    next = (Math.floor(ms / interval) + 1) * interval;
    const raw = surface.raw();
    const { width, height, rgb, indices, palette } = raw;
    if (!rgb && (!indices || !palette)) return;
    const last = count && at(count - 1).pixels;
    const size = same(last, raw) ? 0 : rgb ? rgb.length : indices.length + palette.length;
    let reuse;
    while (count && (bytes + size > maxBytes || count === slots ||
        (count > 1 && at(1).ms <= ms - windowMs))) {
      const { pixels } = at(0);
      ring[oldest] = undefined;
      oldest = (oldest + 1) % slots;
      count--;
      // Only recycle a buffer once its entire run has expired.
      if (!count || at(0).pixels !== pixels) {
        bytes -= pixels.size;
        reuse = pixels;
      }
    }
    const pixels = !size ? last : { width, height, size,
      ...(rgb ? { rgb: copy(rgb, reuse?.rgb) } :
        { indices: copy(indices, reuse?.indices), palette: copy(palette, reuse?.palette) }) };
    ring[(oldest + count++) % slots] = { ms, pixels };
    bytes += size;
  }
  const earliest = () => Math.max(now - windowMs, at(0).ms);
  return {
    sample,
    bounds: () => ({ earliest_ms: earliest(), now_ms: now, fps: 1000 / interval }),
    read(times) {
      // Hold across gaps in engine ticks. Never return future pixels.
      let i = 0, prior, png;
      return times.map(ms => {
        if (ms < earliest() || ms > now) throw Error('Outside frame history');
        while (i + 1 < count && at(i + 1).ms <= ms) i++;
        const frame = at(i);
        if (prior !== frame.pixels) png = encodeFrame(frame.pixels).png;
        prior = frame.pixels;
        return { ms: frame.ms, png };
      });
    }
  };
}

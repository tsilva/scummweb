import { crc32, deflateSync } from 'node:zlib';

function chunk(type, bytes) {
  const block = Buffer.alloc(bytes.length + 12);
  block.writeUInt32BE(bytes.length);
  block.write(type, 4);
  bytes.copy(block, 8);
  block.writeUInt32BE(crc32(block.subarray(4, -4)), block.length - 4);
  return block;
}

// The indexed renderer uploads full-width dirty strips and a separate RGBA
// palette. Keep indices so a palette-only fade also changes the next capture.
// This is the game surface, without the launcher overlay or pointer sprite.
export function indexedFrame() {
  let width, height, indices, palette, plane, colorsTexture;
  return {
    upload(texture, target, level, x, y, w, h, format, type, data) {
      if (!data || level || type !== 5121) return;
      if (format === 6408 && w === 256 && h === 1) {
        // A newly allocated game plane is immediately followed by its
        // palette. A cursor may upload a different palette in the same tick.
        if (!indices || (colorsTexture && texture !== colorsTexture)) return;
        colorsTexture = texture;
        palette = Buffer.from(data.subarray(0, 1024));
        return;
      }
      if (format !== 6406 || w < 160) return;
      if (x || y < 0 || w > 2048 || y + h > 1536 || data.length < w * h)
        throw Error('Unsupported indexed texture');
      if (texture !== plane || width !== w || y + h > height) {
        if (y || h < 100) throw Error('Incomplete initial frame');
        plane = texture;
        colorsTexture = palette = undefined;
        width = w;
        height = h;
        indices = Buffer.alloc(w * h);
      }
      indices.set(data.subarray(0, w * h), y * w);
    },
    capture() {
      if (!indices || palette?.length !== 1024) throw Error('No indexed frame');
      const header = Buffer.alloc(13);
      header.writeUInt32BE(width);
      header.writeUInt32BE(height, 4);
      header[8] = 8;
      header[9] = 3;
      const colors = Buffer.alloc(768);
      for (let i = 0; i < 256; i++) palette.copy(colors, 3 * i, 4 * i, 4 * i + 3);
      const rows = Buffer.alloc((width + 1) * height);
      for (let y = 0; y < height; y++)
        indices.copy(rows, y * (width + 1) + 1, y * width, (y + 1) * width);
      const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
        chunk('PLTE', colors), chunk('IDAT', deflateSync(rows, { level: 1 })), chunk('IEND', Buffer.alloc(0))]);
      return { width, height, png };
    }
  };
}

// Sample virtual time, including the last checkpoint. The first indexed
// picture can arrive several ticks after startup. Hold it over that lead-in.
export function sampleFrames(interval, write) {
  let next = 0, previous;
  return (ms, surface, last) => {
    if (ms < next && !last) return;
    let png;
    try { png = surface.capture().png; }
    catch (error) {
      if (!previous && !last && error.message === 'No indexed frame') return;
      throw error;
    }
    while (next + interval <= ms) {
      write(previous ?? png);
      next += interval;
    }
    write(png);
    next += interval;
    if (last && next < ms + interval) write(png);
    previous = png;
  };
}

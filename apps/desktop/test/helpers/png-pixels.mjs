/**
 * Minimal PNG reader for icon regression tests.
 *
 * The icon resources are checked for contrast, so the tests need real pixels.
 * Decoding PNG with `node:zlib` keeps the check dependency-free: only the
 * subset Pillow emits (8-bit RGB/RGBA, no interlacing) is supported, and any
 * other file fails loudly instead of silently passing.
 */

import { inflateSync } from "node:zlib";

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Returns `{ width, height, data }` with `data` as RGBA bytes. */
export function decodePng(buffer) {
  const bytes = Buffer.from(buffer);
  for (let i = 0; i < SIGNATURE.length; i += 1) {
    if (bytes[i] !== SIGNATURE[i]) {
      throw new Error("not a PNG file");
    }
  }

  let offset = SIGNATURE.length;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idat = [];

  while (offset < bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString("ascii", offset + 4, offset + 8);
    const start = offset + 8;
    const end = start + length;
    if (type === "IHDR") {
      width = bytes.readUInt32BE(start);
      height = bytes.readUInt32BE(start + 4);
      bitDepth = bytes[start + 8];
      colorType = bytes[start + 9];
      interlace = bytes[start + 12];
    } else if (type === "IDAT") {
      idat.push(bytes.subarray(start, end));
    } else if (type === "IEND") {
      break;
    }
    offset = end + 4;
  }

  if (bitDepth !== 8) throw new Error(`unsupported bit depth ${bitDepth}`);
  if (interlace !== 0) throw new Error("interlaced PNG is not supported");
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (channels === 0) throw new Error(`unsupported colour type ${colorType}`);

  const stride = width * channels;
  const raw = inflateSync(Buffer.concat(idat));
  const out = Buffer.alloc(width * height * 4);
  const previous = Buffer.alloc(stride);
  const current = Buffer.alloc(stride);

  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    raw.copy(current, 0, y * (stride + 1) + 1, y * (stride + 1) + 1 + stride);
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? current[x - channels] : 0;
      const up = previous[x];
      const upLeft = x >= channels ? previous[x - channels] : 0;
      switch (filter) {
        case 0:
          break;
        case 1:
          current[x] = (current[x] + left) & 0xff;
          break;
        case 2:
          current[x] = (current[x] + up) & 0xff;
          break;
        case 3:
          current[x] = (current[x] + ((left + up) >> 1)) & 0xff;
          break;
        case 4:
          current[x] = (current[x] + paeth(left, up, upLeft)) & 0xff;
          break;
        default:
          throw new Error(`unsupported PNG filter ${filter}`);
      }
    }
    for (let x = 0; x < width; x += 1) {
      const src = x * channels;
      const dst = (y * width + x) * 4;
      out[dst] = current[src];
      out[dst + 1] = current[src + 1];
      out[dst + 2] = current[src + 2];
      out[dst + 3] = channels === 4 ? current[src + 3] : 255;
    }
    current.copy(previous);
  }

  return { width, height, data: out };
}

/** Luminance of the pixel at `index` in the RGBA buffer. */
export function luminance(data, index) {
  return 0.299 * data[index] + 0.587 * data[index + 1] + 0.114 * data[index + 2];
}

/** Split opaque pixels into tile (light) and mark (darker) buckets. */
export function contrastStats(image, tileFloor = 236) {
  let tileCount = 0;
  let markCount = 0;
  let tileSum = 0;
  let markSum = 0;
  let markMin = 255;
  for (let i = 0; i < image.data.length; i += 4) {
    if (image.data[i + 3] < 200) continue;
    const lum = luminance(image.data, i);
    if (lum > tileFloor) {
      tileCount += 1;
      tileSum += lum;
    } else {
      markCount += 1;
      markSum += lum;
      if (lum < markMin) markMin = lum;
    }
  }
  return {
    tileCount,
    markCount,
    tileMean: tileCount ? tileSum / tileCount : 0,
    markMin: markCount ? markMin : 255,
    markMean: markCount ? markSum / markCount : 255,
  };
}

/** Smallest and largest luminance in a list, without spreading huge arrays. */
export function luminanceRange(values) {
  let min = 255;
  let max = 0;
  for (const value of values) {
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return { min, max };
}

/** Read the sizes and payloads declared in an ICO container. */
export function readIcoEntries(buffer) {
  const bytes = Buffer.from(buffer);
  const count = bytes.readUInt16LE(4);
  const entries = [];
  for (let i = 0; i < count; i += 1) {
    const offset = 6 + i * 16;
    const size = bytes.readUInt32LE(offset + 8);
    const start = bytes.readUInt32LE(offset + 12);
    entries.push({
      width: bytes[offset] || 256,
      height: bytes[offset + 1] || 256,
      size,
      payload: bytes.subarray(start, start + size),
    });
  }
  return entries;
}

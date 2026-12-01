import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ASSETS_DIR = path.resolve(import.meta.dirname, '..', 'assets');
fs.mkdirSync(ASSETS_DIR, { recursive: true });

// Precompute CRC32 table for valid PNG chunks.
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter None
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }

  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function clamp(v, min = 0, max = 255) {
  return Math.max(min, Math.min(max, Math.round(v)));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function drawIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const cx = size / 2;
  const cy = size / 2;
  const radius = size * 0.24;
  const half = size * 0.44;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const dx = Math.abs(px - cx) - (half - radius);
      const dy = Math.abs(py - cy) - (half - radius);
      const distRect = Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - radius;

      if (distRect > 1.0) continue;

      const aa = Math.max(0, Math.min(1, 0.8 - distRect));
      const t = (px + py) / (2 * size);

      // Indigo -> Cyan-Violet gradient badge
      let r = lerp(79, 14, t);
      let g = lerp(70, 165, t);
      let b = lerp(229, 233, t);

      // Subtle inner highlight
      const nx = (px - cx) / size;
      const ny = (py - cy) / size;

      // 4-point AI spark star in the center + subtle ring
      const starDist = Math.abs(nx) * 0.85 + Math.abs(ny) * 0.85;
      const axisCross = Math.min(Math.abs(nx), Math.abs(ny));
      const radial = Math.hypot(nx, ny);

      // Crisp 4-pointed star SDF approximation
      const inStar = (radial < 0.28 && (axisCross < 0.055 * (1 - radial / 0.34) || starDist < 0.14));
      // Small secondary spark top-right
      const sx = nx - 0.19;
      const sy = ny + 0.19;
      const smallRadial = Math.hypot(sx, sy);
      const smallCross = Math.min(Math.abs(sx), Math.abs(sy));
      const inSmallSpark = smallRadial < 0.095 && (smallCross < 0.024 || (Math.abs(sx) + Math.abs(sy)) < 0.055);

      if (inStar || inSmallSpark) {
        r = 255;
        g = 255;
        b = 255;
      }

      const idx = (y * size + x) * 4;
      rgba[idx] = clamp(r);
      rgba[idx + 1] = clamp(g);
      rgba[idx + 2] = clamp(b);
      rgba[idx + 3] = clamp(aa * 255);
    }
  }

  return encodePng(size, size, rgba);
}

for (const size of [16, 32, 48, 128]) {
  const out = path.join(ASSETS_DIR, `icon${size}.png`);
  fs.writeFileSync(out, drawIcon(size));
  console.log(`Generated ${out}`);
}

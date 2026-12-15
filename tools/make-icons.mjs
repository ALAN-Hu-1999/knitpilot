// Generate PWA PNG icons with zero dependencies (zlib + hand-rolled PNG encoder).
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(size, pixel) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  let p = 0;
  for (let y = 0; y < size; y++) {
    raw[p++] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixel(x, y, size);
      raw[p++] = r; raw[p++] = g; raw[p++] = b; raw[p++] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// Yarn ball on deep-green rounded square + two knitting needles.
function iconPixel(x, y, s) {
  const u = x / s, v = y / s;
  // background with rounded corners (transparent outside)
  const r = 0.22;
  const dx = Math.max(r - u, u - (1 - r), 0);
  const dy = Math.max(r - v, v - (1 - r), 0);
  const inRounded = !(dx > 0 && dy > 0 && Math.hypot(dx, dy) > r + 1e-9) && u > 0.001 && u < 0.999 && v > 0.001 && v < 0.999;
  if (!inRounded) return [0, 0, 0, 0];
  // needles (diagonal light bars under ball)
  const needleDist = Math.abs((v - 0.42) - (u - 0.5) * 0.9);
  const needle2Dist = Math.abs((v - 0.58) - (u - 0.5) * -0.9);
  if ((needleDist < 0.018 || needle2Dist < 0.018) && u > 0.12 && u < 0.88) return [210, 220, 215, 255];
  // yarn ball
  const cx = 0.5, cy = 0.5, rad = 0.27;
  const d = Math.hypot(u - cx, v - cy);
  if (d < rad) {
    // curved strand shading
    const strand = Math.sin((u * 9 + v * 5) * Math.PI * 2) > 0.25;
    const edge = d > rad * 0.82;
    if (edge) return [190, 60, 70, 255];
    return strand ? [232, 84, 96, 255] : [204, 52, 66, 255];
  }
  return [14, 59, 46, 255];
}

const here = dirname(fileURLToPath(import.meta.url));
const outDir = `${here}/../icons`;
mkdirSync(outDir, { recursive: true });
for (const [name, size] of [['icon-192.png', 192], ['icon-512.png', 512], ['apple-touch-icon.png', 180]]) {
  writeFileSync(`${outDir}/${name}`, encodePng(size, iconPixel));
  console.log(`wrote icons/${name} (${size}x${size})`);
}

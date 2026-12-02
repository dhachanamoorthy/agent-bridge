// Generates the PWA icons in public/ (committed). Run after changing the design: `pnpm icons`.
// Pure Node (zlib) so no image tooling is needed: a full-bleed square (safe for maskable icons)
// with a white bridge arch and two piers.
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const BG = [59, 91, 219];
const FG = [255, 255, 255];
const SAMPLES = 4;

/** 1 = foreground, in unit coordinates (0..1). */
function shape(x, y) {
  const cx = 0.5;
  const cy = 0.62;
  const d = Math.hypot(x - cx, y - cy);
  const arch = y <= cy && d >= 0.2 && d <= 0.29;
  const deck = y >= 0.3 && y <= 0.36 && x >= 0.16 && x <= 0.84;
  const pier = y >= cy - 0.01 && y <= 0.76 && ((x >= 0.21 && x <= 0.3) || (x >= 0.7 && x <= 0.79));
  return arch || deck || pier ? 1 : 0;
}

function crcTable() {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
}
const CRC = crcTable();
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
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

function png(size) {
  const rows = [];
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 3);
    for (let x = 0; x < size; x++) {
      let hit = 0;
      for (let sy = 0; sy < SAMPLES; sy++) {
        for (let sx = 0; sx < SAMPLES; sx++) {
          hit += shape((x + (sx + 0.5) / SAMPLES) / size, (y + (sy + 0.5) / SAMPLES) / size);
        }
      }
      const a = hit / (SAMPLES * SAMPLES);
      for (let ch = 0; ch < 3; ch++) {
        row[1 + x * 3 + ch] = Math.round(BG[ch] * (1 - a) + FG[ch] * a);
      }
    }
    rows.push(row);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(rows), { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const out = new URL('../public/', import.meta.url);
for (const [name, size] of [
  ['icon-192.png', 192],
  ['icon-512.png', 512],
  ['apple-touch-icon.png', 180],
]) {
  writeFileSync(new URL(name, out), png(size));
}

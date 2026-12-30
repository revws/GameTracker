import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  crcTable[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.concat([t, data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc32(crcBuf), 0);
  return Buffer.concat([len, t, data, c]);
}

function makePng(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const half = size / 2;
  const rCorner = size * 0.22;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0;
    for (let x = 0; x < size; x++) {
      const idx = rowStart + 1 + x * 4;
      const dx = Math.max(0, Math.abs(x - half) - (half - rCorner));
      const dy = Math.max(0, Math.abs(y - half) - (half - rCorner));
      const cornerDist = Math.hypot(dx, dy);
      if (cornerDist > rCorner) {
        raw[idx] = raw[idx+1] = raw[idx+2] = raw[idx+3] = 0;
        continue;
      }

      const nx = x / size;
      const ny = y / size;
      let R = Math.round(14 + nx * 24);
      let G = Math.round(22 + ny * 38);
      let B = Math.round(52 + nx * 70 + ny * 30);

      // Glowing border ring
      if (cornerDist > rCorner - size * 0.055) {
        R = 59; G = 149; B = 227;
      }

      // Stylized centered controller bar & left/right grips
      const gx = x - half;
      const gy = y - half;
      const bodyW = size * 0.22;
      const bodyH = size * 0.12;
      const gripR = size * 0.13;
      const inCenter = Math.abs(gx) <= bodyW && Math.abs(gy) <= bodyH;
      const inLeft = Math.hypot(gx + bodyW, gy - size * 0.03) <= gripR;
      const inRight = Math.hypot(gx - bodyW, gy - size * 0.03) <= gripR;
      if (inCenter || inLeft || inRight) {
        R = 240; G = 249; B = 255;
      }

      // Subtle emerald accent buttons on right grip
      if (Math.hypot(gx - bodyW, gy + size * 0.02) <= size * 0.038) {
        R = 16; G = 185; B = 129;
      }

      raw[idx] = R;
      raw[idx + 1] = G;
      raw[idx + 2] = B;
      raw[idx + 3] = 255;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

const baseRes = path.join(import.meta.dirname, 'res');
for (const [dir, sz] of [
  ['mipmap-mdpi', 48],
  ['mipmap-hdpi', 72],
  ['mipmap-xhdpi', 96],
  ['mipmap-xxhdpi', 144],
  ['mipmap-xxxhdpi', 192]
]) {
  const out = path.join(baseRes, dir);
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'ic_launcher.png'), makePng(sz));
}
console.log('Generated GameTracker launcher PNG icons.');

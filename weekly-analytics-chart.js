'use strict';

const zlib = require('node:zlib');

const WIDTH = 640;
const HEIGHT = 400;
const PALETTE = [
  [45, 212, 191],
  [96, 165, 250],
  [167, 139, 250],
  [245, 158, 11],
  [244, 114, 182],
  [52, 211, 153],
  [251, 113, 133],
];

let crcTable;
function crc32(buffer) {
  if (!crcTable) {
    crcTable = Array.from({ length: 256 }, (_, index) => {
      let value = index;
      for (let bit = 0; bit < 8; bit += 1) value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
      return value >>> 0;
    });
  }
  let crc = 0xffffffff;
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuffer = Buffer.from(type, 'ascii');
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  typeBuffer.copy(chunk, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 8 + data.length);
  return chunk;
}

function normalizeSources(sources) {
  return (Array.isArray(sources) ? sources : [])
    .map((entry) => ({ source: String(entry?.source || 'other'), amount: Number(entry?.amount) || 0 }))
    .filter((entry) => entry.amount > 0);
}

function createWeeklyAnalyticsChart(sources) {
  const entries = normalizeSources(sources);
  const total = entries.reduce((sum, entry) => sum + entry.amount, 0);
  const cumulative = [];
  entries.reduce((sum, entry) => {
    const next = sum + (entry.amount / total);
    cumulative.push(next);
    return next;
  }, 0);

  const pixels = Buffer.alloc((WIDTH * 4 + 1) * HEIGHT);
  const centerX = WIDTH / 2;
  const centerY = HEIGHT / 2;
  const outerRadius = 164;
  const innerRadius = 88;
  const background = [15, 23, 42, 255];
  const empty = [71, 85, 105, 255];

  for (let y = 0; y < HEIGHT; y += 1) {
    const rowStart = y * (WIDTH * 4 + 1);
    pixels[rowStart] = 0;
    for (let x = 0; x < WIDTH; x += 1) {
      const offset = rowStart + 1 + x * 4;
      const distance = Math.hypot(x + 0.5 - centerX, y + 0.5 - centerY);
      let color = background;
      if (distance >= innerRadius && distance <= outerRadius) {
        if (!entries.length) {
          color = empty;
        } else {
          let angle = Math.atan2(y + 0.5 - centerY, x + 0.5 - centerX) + (Math.PI / 2);
          if (angle < 0) angle += Math.PI * 2;
          const fraction = angle / (Math.PI * 2);
          const segment = cumulative.findIndex((limit) => fraction <= limit);
          color = [...PALETTE[(segment < 0 ? entries.length - 1 : segment) % PALETTE.length], 255];
        }
      }
      pixels[offset] = color[0];
      pixels[offset + 1] = color[1];
      pixels[offset + 2] = color[2];
      pixels[offset + 3] = color[3];
    }
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(WIDTH, 0);
  header.writeUInt32BE(HEIGHT, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    pngChunk('IHDR', header),
    pngChunk('IDAT', zlib.deflateSync(pixels, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

module.exports = { createWeeklyAnalyticsChart, normalizeSources, PALETTE };

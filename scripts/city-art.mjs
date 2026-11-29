#!/usr/bin/env node
// Export the city's pixel art as PNG sheets, for reviewing the art and for the docs.
//   node scripts/city-art.mjs [out-dir]   (default docs/city/assets)
// The dashboard doesn't need these files: it draws the same sprites from skill/city/art.mjs at load time.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
import {
  ANIMS, BACK_ANIMS, CHAR_H, CHAR_W, ICONS, Pix, makeLook, paintBuilding, paintCharacter, paintFountain, paintGround, paintIcon, paintPackage, paintProp,
} from '../skill/city/art.mjs';
import { BUILDINGS, PROPS, TILE } from '../skill/city/world.mjs';

export function png(pix, scale = 1) {
  const w = pix.w * scale; const h = pix.h * scale;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const s = (Math.floor(y / scale) * pix.w + Math.floor(x / scale)) * 4;
      for (let k = 0; k < 4; k++) raw[y * (w * 4 + 1) + 1 + x * 4 + k] = pix.data[s + k];
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// The town as the dashboard composes it (back to front), without characters.
function town() {
  const ground = paintGround();
  const pix = new Pix(ground.pix.w, ground.pix.h + 80);
  const oy = 80;
  pix.draw(ground.pix, 0, oy);
  const screen = (X, Y) => [ground.ox + X - Y, oy + ground.oy + Math.floor((X + Y) / 2)];
  const items = [];
  for (const [id, b] of Object.entries(BUILDINGS)) items.push({ depth: b.x1 + b.y1 - 1, x: b.x0, y: b.y0, s: paintBuilding(id, { lit: id === 'code' }) });
  for (const p of PROPS) items.push({ depth: p.x + p.y + 1, x: p.x, y: p.y, s: paintProp(p, 0, { active: true }) });
  items.push({ depth: 12 + 12, x: 11, y: 11, s: paintFountain(0) });
  items.sort((a, b) => a.depth - b.depth);
  for (const it of items) { const [sx, sy] = screen(it.x * TILE, it.y * TILE); pix.draw(it.s.pix, sx - it.s.ax, sy - it.s.ay); }
  return pix;
}


export function exportAll(out) {
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'town.png'), png(town(), 2));
  // Character sheets: one row per animation, front frames then back frames.
  for (const role of ['boss', 'orchestrator', 'driver', 'coder', 'reviewer', 'mechanic']) {
    const anims = Object.entries(ANIMS);
    const cols = Math.max(...anims.map(([, a]) => a.frames.length)) * 2 + 1;
    const sheet = new Pix(cols * CHAR_W, anims.length * CHAR_H);
    const look = makeLook(role, 12345);
    anims.forEach(([name, a], row) => {
      a.frames.forEach((_, i) => {
        sheet.draw(paintCharacter(look, name, i, 'front'), i * CHAR_W, row * CHAR_H);
        if (BACK_ANIMS.has(name)) sheet.draw(paintCharacter(look, name, i, 'back'), (a.frames.length + 1 + i) * CHAR_W, row * CHAR_H);
      });
    });
    writeFileSync(join(out, `character-${role}.png`), png(sheet, 3));
  }

  // Props, packages and icons.
  const kinds = [...new Set(PROPS.map((p) => p.kind))];
  const props = new Pix(kinds.length * 80, 100);
  kinds.forEach((k, i) => { const s = paintProp(PROPS.find((p) => p.kind === k), 0, { active: true }); props.draw(s.pix, i * 80 + 40 - s.ax, 70 - s.ay); });
  writeFileSync(join(out, 'props.png'), png(props, 3));
  const misc = new Pix(ICONS.length * 12 + 4 * 30, 30);
  ICONS.forEach((n, i) => misc.draw(paintIcon(n), i * 12, 2));
  ['plain', 'rejected', 'approved', 'sealed'].forEach((t, i) => misc.draw(paintPackage(t).pix, ICONS.length * 12 + i * 30, 2));
  writeFileSync(join(out, 'icons-packages.png'), png(misc, 4));
  console.log(`wrote the city's art to ${out}`);
}

if (import.meta.url === `file://${process.argv[1]}`) exportAll(process.argv[2] ?? 'docs/city/assets');

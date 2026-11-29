// Original pixel art for the city, drawn as code into plain RGBA buffers. Nothing here touches the DOM, so the same
// sprites render in the browser (sprites.mjs turns them into canvases) and in Node (scripts/city-art.mjs writes PNGs).
//
// Isometric painting uses world pixels: a tile is 16 × 16 on the ground, and a point (X, Y, Z) lands on the screen at
// (X − Y, ⌊(X + Y) / 2⌋ − Z). That mapping never leaves gaps or double-paints a pixel, so 2:1 edges come out crisp.
import { BUILDINGS, GROUND, PROPS, SIZE, TILE } from './world.mjs';

// ---- Pixel buffers ------------------------------------------------------------------------------------------------
const colorCache = new Map();
export function rgba(c) {
  if (Array.isArray(c)) return c;
  let v = colorCache.get(c);
  if (!v) {
    const h = c.replace('#', '');
    v = [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), h.length === 8 ? parseInt(h.slice(6, 8), 16) : 255];
    colorCache.set(c, v);
  }
  return v;
}

export class Pix {
  constructor(w, h) { this.w = w; this.h = h; this.data = new Uint8ClampedArray(w * h * 4); }
  set(x, y, c) {
    x |= 0; y |= 0;
    if (x < 0 || y < 0 || x >= this.w || y >= this.h || c == null) return;
    const [r, g, b, a] = rgba(c);
    const i = (y * this.w + x) * 4;
    if (a === 255) { this.data[i] = r; this.data[i + 1] = g; this.data[i + 2] = b; this.data[i + 3] = 255; return; }
    const k = a / 255; // blend over what is there
    this.data[i] = r * k + this.data[i] * (1 - k); this.data[i + 1] = g * k + this.data[i + 1] * (1 - k);
    this.data[i + 2] = b * k + this.data[i + 2] * (1 - k); this.data[i + 3] = Math.max(this.data[i + 3], a);
  }
  alpha(x, y) { return x < 0 || y < 0 || x >= this.w || y >= this.h ? 0 : this.data[(y * this.w + x) * 4 + 3]; }
  rect(x, y, w, h, c) { for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.set(x + i, y + j, c); }
  // A dark 1px line around everything opaque: the classic sprite outline.
  outline(c = INK, { inner = false } = {}) {
    const marks = [];
    for (let y = 0; y < this.h; y++) for (let x = 0; x < this.w; x++) {
      if (this.alpha(x, y) > 0) continue;
      if (this.alpha(x - 1, y) || this.alpha(x + 1, y) || this.alpha(x, y - 1) || this.alpha(x, y + 1)) marks.push([x, y]);
    }
    for (const [x, y] of marks) this.set(x, y, c);
    if (inner) return this;
    return this;
  }
  flipped() {
    const out = new Pix(this.w, this.h);
    for (let y = 0; y < this.h; y++) for (let x = 0; x < this.w; x++) {
      const s = (y * this.w + x) * 4; const d = (y * this.w + (this.w - 1 - x)) * 4;
      for (let k = 0; k < 4; k++) out.data[d + k] = this.data[s + k];
    }
    return out;
  }
  draw(src, dx, dy) {
    for (let y = 0; y < src.h; y++) for (let x = 0; x < src.w; x++) {
      const i = (y * src.w + x) * 4;
      if (src.data[i + 3]) this.set(dx + x, dy + y, [src.data[i], src.data[i + 1], src.data[i + 2], src.data[i + 3]]);
    }
  }
}

// Blend two opaque colors: k = 0 is a, k = 1 is b.
export function mix(a, b, k) {
  const [r1, g1, b1] = rgba(a); const [r2, g2, b2] = rgba(b);
  const h = (v) => Math.round(v).toString(16).padStart(2, '0');
  return `#${h(r1 + (r2 - r1) * k)}${h(g1 + (g2 - g1) * k)}${h(b1 + (b2 - b1) * k)}`;
}

// A deterministic noise source for dithering, so every render of the town is identical.
const noise = (x, y, s = 0) => {
  let h = (x * 374761393 + y * 668265263 + s * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

// ---- Palette ------------------------------------------------------------------------------------------------------
export const INK = '#2b2235';
const P = {
  grass: '#79c25a', grassLight: '#8ed36c', grassDark: '#62ab48', grassDeep: '#4f9140',
  road: '#a8a1b8', roadDark: '#938ca6', roadLight: '#bdb7cb', curb: '#d3cedd',
  paving: '#e4d1ab', pavingDark: '#cfb88e', wood: '#cf9560', woodDark: '#b07849', patio: '#f1e4cb', patioDark: '#e2cfaa',
  plaza: '#e0d8e5', plazaDark: '#cec4d6', park: '#e3cb98', parkDark: '#cfb37c', dirt: '#8f5d3f', dirtDark: '#6d4530', water: '#5fb8e8', waterLight: '#a6e2ff', waterDark: '#3f8fc8',
  glass: '#4d5f8f', glassLit: '#ffe08a', glassShine: '#8fa6d6', frame: '#ffffff', door: '#5a3b2e', doorLight: '#7a5240',
  white: '#ffffff', paper: '#f7f3e8', metal: '#9aa3b5', metalDark: '#6f7890', metalLight: '#c3cad8', wood2: '#8a5a3a', wood2Dark: '#6c432b',
  red: '#e2574c', redDark: '#b73a33', green: '#4cc26a', greenDark: '#2f9a4c', amber: '#f2b544', blue: '#4f7fe0', purple: '#7a4fb0', purpleDark: '#5a3790',
  cardboard: '#d9a66b', cardboardDark: '#b98549', tape: '#f3d9a6',
};

// ---- Isometric painter --------------------------------------------------------------------------------------------
// A canvas plus the screen position of world (0, 0, 0).
export class Iso {
  constructor(w, h, ox, oy) { this.pix = new Pix(w, h); this.ox = ox; this.oy = oy; }
  plot(X, Y, Z, c) { this.pix.set(this.ox + X - Y, this.oy + Math.floor((X + Y) / 2) - Z, c); }
  // A solid box from (X, Y, Z) of size w × d × h. `col` is a color or a function (face, u, v) → color, where face is
  // 'top', 'left' (the Y = max face, facing the lower left) or 'right' (the X = max face, facing the lower right).
  box(X, Y, Z, w, d, h, col) {
    const c = typeof col === 'function' ? col : (f) => col[f];
    for (let u = 0; u < w; u++) for (let v = 0; v < h; v++) this.plot(X + u, Y + d - 1, Z + v, c('left', u, v));
    for (let u = 0; u < d; u++) for (let v = 0; v < h; v++) this.plot(X + w - 1, Y + d - 1 - u, Z + v, c('right', u, v));
    for (let a = 0; a < w; a++) for (let b = 0; b < d; b++) this.plot(X + a, Y + b, Z + h, c('top', a, b));
  }
  // Paint on a wall in its own coordinates: u along the wall from its left end, v up from its base.
  wall(face, X, Y, w, d) {
    const iso = this;
    const at = face === 'left' ? (u, v, Z0) => [X + u, Y + d - 1, Z0 + v] : (u, v, Z0) => [X + w - 1, Y + d - 1 - u, Z0 + v];
    return {
      length: face === 'left' ? w : d,
      px(u, v, c, Z0 = 0) { const [a, b, z] = at(u, v, Z0); iso.plot(a, b, z, c); },
      rect(u, v, rw, rh, c) { for (let i = 0; i < rw; i++) for (let j = 0; j < rh; j++) this.px(u + i, v + j, typeof c === 'function' ? c(i, j) : c); },
      // Something sticking out of the wall (an awning, a sign's edge): `out` world pixels in front of it.
      out(u, v, out, c) {
        const [a, b, z] = at(u, v, 0);
        if (face === 'left') iso.plot(a, b + out, z, c); else iso.plot(a + out, b, z, c);
      },
      text(str, u, v, c, scale = 1) {
        let x = u;
        for (const ch of str) {
          const g = FONT[ch] ?? FONT[' '];
          g.forEach((row, j) => [...row].forEach((bit, i) => {
            if (bit === '#') for (let sx = 0; sx < scale; sx++) for (let sy = 0; sy < scale; sy++) this.px(x + i * scale + sx, v + (6 - j) * scale + sy, c);
          }));
          x += (g[0].length + 1) * scale;
        }
      },
    };
  }
}
export const textWidth = (str, scale = 1) => [...str].reduce((w, ch) => w + ((FONT[ch] ?? FONT[' '])[0].length + 1) * scale, -scale);

// A 5×7 pixel font for signs (only what the town needs).
const FONT = Object.fromEntries(Object.entries({
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'], B: ['####.', '#...#', '#...#', '####.', '#...#', '#...#', '####.'],
  C: ['.####', '#....', '#....', '#....', '#....', '#....', '.####'], D: ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.'],
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'], F: ['#####', '#....', '#....', '####.', '#....', '#....', '#....'],
  G: ['.####', '#....', '#....', '#.###', '#...#', '#...#', '.###.'], H: ['#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  I: ['###', '.#.', '.#.', '.#.', '.#.', '.#.', '###'], K: ['#...#', '#..#.', '#.#..', '##...', '#.#..', '#..#.', '#...#'],
  L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'], M: ['#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '#...#'],
  N: ['#...#', '##..#', '#.#.#', '#..##', '#...#', '#...#', '#...#'], O: ['.###.', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  P: ['####.', '#...#', '#...#', '####.', '#....', '#....', '#....'], Q: ['.###.', '#...#', '#...#', '#...#', '#.#.#', '#..#.', '.##.#'],
  R: ['####.', '#...#', '#...#', '####.', '#.#..', '#..#.', '#...#'], S: ['.####', '#....', '#....', '.###.', '....#', '....#', '####.'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'], U: ['#...#', '#...#', '#...#', '#...#', '#...#', '#...#', '.###.'],
  V: ['#...#', '#...#', '#...#', '#...#', '#...#', '.#.#.', '..#..'], W: ['#...#', '#...#', '#...#', '#.#.#', '#.#.#', '##.##', '#...#'],
  Y: ['#...#', '#...#', '.#.#.', '..#..', '..#..', '..#..', '..#..'], ' ': ['..', '..', '..', '..', '..', '..', '..'],
  '<': ['...#', '..#.', '.#..', '#...', '.#..', '..#.', '...#'], '>': ['#...', '.#..', '..#.', '...#', '..#.', '.#..', '#...'],
  '/': ['....#', '...#.', '...#.', '..#..', '.#...', '.#...', '#....'], '&': ['.##..', '#..#.', '.##..', '.#..#', '#.##.', '#..#.', '.##.#'],
  '·': ['.', '.', '.', '#', '.', '.', '.'],
}));

// ---- Ground -------------------------------------------------------------------------------------------------------
// The whole town's ground as one image: tiles, curbs and the earth under the edges of the map.
export const GROUND_EDGE = 10;
export function paintGround() {
  const W = SIZE * TILE;
  const iso = new Iso(2 * W + 2, W + GROUND_EDGE + 2, W + 1, 1);
  const at = (x, y) => GROUND[Math.max(0, Math.min(SIZE - 1, y))][Math.max(0, Math.min(SIZE - 1, x))];
  for (let X = 0; X < W; X++) for (let Y = 0; Y < W; Y++) {
    const tx = Math.floor(X / TILE); const ty = Math.floor(Y / TILE);
    const u = X % TILE; const v = Y % TILE;
    const type = GROUND[ty][tx];
    const n = noise(X, Y);
    let c;
    switch (type) {
      case 'road': {
        const sx = Math.floor((X + (Math.floor(Y / 8) % 2) * 4) / 8); const stone = noise(sx, Math.floor(Y / 8), 7);
        c = (X + (Math.floor(Y / 8) % 2) * 4) % 8 === 0 || Y % 8 === 0 ? P.roadDark : stone < 0.25 ? P.roadLight : stone > 0.85 ? '#9d96ae' : P.road;
        // Curbs where a road meets anything else.
        if ((u === 0 && at(tx - 1, ty) !== 'road') || (v === 0 && at(tx, ty - 1) !== 'road') || (u === 15 && at(tx + 1, ty) !== 'road') || (v === 15 && at(tx, ty + 1) !== 'road')) c = P.curb;
        break;
      }
      case 'paving': case 'building': c = (X + (Math.floor(Y / 4) % 2) * 4) % 8 === 0 || Y % 4 === 0 ? P.pavingDark : n < 0.05 ? '#ead9b8' : P.paving; break;
      case 'wood': c = Y % 4 === 0 || (X + Math.floor(Y / 4) * 5) % 16 === 0 ? P.woodDark : n < 0.08 ? '#d6a06c' : P.wood; break;
      case 'patio': c = (Math.floor(X / 8) + Math.floor(Y / 8)) % 2 ? P.patioDark : P.patio; break;
      case 'plaza': case 'water': {
        const r = Math.hypot(X - 12 * TILE, Y - 12 * TILE);
        c = Math.floor(r / 7) % 2 ? P.plazaDark : P.plaza;
        if (n < 0.04) c = '#ebe4ef';
        break;
      }
      case 'parkpath': c = n < 0.12 ? P.parkDark : n > 0.95 ? '#f0dcae' : P.park; break;
      default: c = n < 0.06 ? P.grassLight : n > 0.93 ? P.grassDark : P.grass;
        if (noise(Math.floor(X / 3), Math.floor(Y / 3), 3) > 0.97) c = P.grassDeep;
    }
    iso.plot(X, Y, 0, c);
  }
  // The earth below the two front edges, so the town reads as a small diorama.
  for (let i = 0; i < W; i++) for (let z = 1; z <= GROUND_EDGE; z++) {
    const c = z <= 2 ? P.grassDeep : noise(i, z, 9) < 0.15 ? P.dirtDark : P.dirt;
    iso.plot(i, W - 1, -z, c);
    iso.plot(W - 1, i, -z, z <= 2 ? P.grassDeep : noise(i, z, 5) < 0.15 ? P.dirtDark : '#7d5036');
  }
  return iso;
}

// ---- Buildings ----------------------------------------------------------------------------------------------------
const B_STYLE = {
  ops: { left: '#86cfc6', right: '#62aea6', base: '#3e7f7a', roof: '#3f6f9a', rim: '#2f557a', sign: '#2f557a', ink: '#ffffff', face: 'left', text: 'OPS', awning: ['#3f6f9a', '#ffffff'] },
  hq: { left: '#f3b0a5', right: '#db8b84', base: '#a8605c', roof: '#7a4fb0', rim: '#5a3790', sign: '#5a3790', ink: '#ffd85a', face: 'right', text: 'THE CREW HQ', awning: ['#e2574c', '#ffffff'], tall: true },
  code: { left: '#f5bf86', right: '#da9c62', base: '#a8703f', roof: '#5162b8', rim: '#3a4892', sign: '#2f3a7a', ink: '#ffffff', face: 'left', text: '</> CODE', awning: ['#4f7fe0', '#2f5bc0'] },
  review: { left: '#f6c891', right: '#dca46b', base: '#a8743f', roof: '#4c58ac', rim: '#363f86', sign: '#2f3a7a', ink: '#ffffff', face: 'left', text: 'REVIEW', awning: ['#f08a3c', '#ffffff'] },
  checks: { left: '#e6ab93', right: '#c88b75', base: '#8f5a4a', roof: '#3d4a8f', rim: '#2b3570', sign: '#22295a', ink: '#8dffb0', face: 'left', text: 'CHECKS', awning: null },
  ship: { left: '#a7cbe9', right: '#82a9d0', base: '#4f6f95', roof: '#c9544f', rim: '#9c3a36', sign: '#c9544f', ink: '#ffffff', face: 'right', text: 'GIT & SHIP', awning: ['#c9544f', '#ffffff'] },
  cafe: { left: '#f7e7c8', right: '#e2caa2', base: '#a88b62', roof: '#8c5a3c', rim: '#6d432b', sign: '#6d432b', ink: '#fff3d6', face: 'right', text: 'CAFE', awning: ['#e2574c', '#ffffff'] },
};

// One building sprite. `lit` swaps the windows to the warm glow used while agents work inside.
export function paintBuilding(id, { lit = false } = {}) {
  const b = BUILDINGS[id];
  const st = B_STYLE[id];
  const W = (b.x1 - b.x0) * TILE; const D = (b.y1 - b.y0) * TILE; const H = b.h;
  const top = id === 'hq' ? 34 : id === 'checks' ? 30 : 16;
  const iso = new Iso(W + D + 8, Math.ceil((W + D) / 2) + H + top + 8, D + 4, H + top + 4);
  const wallColor = (f, u, v) => {
    if (f === 'top') return u < 3 || v < 3 || u >= W - 3 || v >= D - 3 ? st.rim : u === 3 || v === 3 ? mix(st.roof, '#000000', 0.18) : st.roof;
    const shade = f === 'left' ? st.left : st.right;
    if (v < 4) return st.base;
    if (v >= H - 2) return mix(shade, '#ffffff', 0.3);
    return noise(u, v, f === 'left' ? 1 : 2) < 0.05 ? mix(shade, f === 'left' ? '#ffffff' : '#000000', 0.07) : shade;
  };
  iso.box(0, 0, 0, W, D, H, wallColor);
  // Parapet lip and a light edge where the two walls meet.
  for (let v = 4; v < H; v++) iso.plot(W - 1, D - 1, v, mix(st.left, '#ffffff', 0.35));
  const faces = { left: iso.wall('left', 0, 0, W, D), right: iso.wall('right', 0, 0, W, D) };
  const glass = (i, j, w, h) => (lit ? (j === h - 1 || i === 0 ? '#fff3c2' : P.glassLit) : (i + (h - 1 - j)) % 7 === 0 ? P.glassShine : P.glass);
  const window = (f, u, v, w, h) => {
    f.rect(u - 1, v - 1, w + 2, h + 2, P.frame);
    f.rect(u, v, w, h, (i, j) => glass(i, j, w, h));
    f.rect(u, v + Math.floor(h / 2), w, 1, P.frame);
    for (let i = -1; i <= w; i++) f.px(u + i, v - 2, '#ffffff'); // sill
  };
  const door = (f, u) => {
    f.rect(u - 1, 0, 12, 19, P.frame);
    f.rect(u, 0, 10, 18, (i, j) => (i === 4 || i === 5 ? P.doorLight : j > 9 && j < 16 && i > 0 && i < 9 && i !== 4 && i !== 5 ? (lit ? P.glassLit : P.glass) : P.door));
  };
  const signFace = faces[st.face];
  const otherFace = faces[st.face === 'left' ? 'right' : 'left'];
  const L = signFace.length;
  // Door and windows on the sign face; windows on the other face.
  const doorU = st.face === 'left' ? (b.door[0] - b.x0) * TILE + 3 : (b.y1 - 1 - b.door[1]) * TILE + 3;
  door(signFace, doorU);
  for (let u = 6; u + 12 < L - 2; u += 18) if (u + 12 < doorU - 2 || u > doorU + 13) window(signFace, u, 8, 11, 12);
  for (let u = 6; u + 12 < otherFace.length - 2; u += 18) window(otherFace, u, 8, 11, 12);
  if (H > 44) for (let u = 6; u + 12 < otherFace.length - 2; u += 18) window(otherFace, u, 28, 11, 10);
  if (H > 44) for (let u = 6; u + 12 < L - 2; u += 18) window(signFace, u, 28, 11, 10);
  // Awning over the door: stripes leaning out from the wall.
  if (st.awning) {
    const aw0 = Math.max(1, doorU - 6); const aw1 = Math.min(L - 1, doorU + 16);
    for (let u = aw0; u < aw1; u++) for (let k = 0; k <= 6; k++) {
      const c = Math.floor((u - aw0) / 4) % 2 ? st.awning[1] : st.awning[0];
      // Two rows per step leave no gaps on the slope; the front edge gets a darker valance.
      signFace.out(u, 26 - k, k, c);
      signFace.out(u, 25 - k, k, k === 6 ? mix(c, '#000000', 0.25) : c);
    }
  }
  // The sign: a board high on the sign face with the building's name.
  const tw = textWidth(st.text);
  const su = Math.max(2, Math.floor((L - tw) / 2)) - 3;
  const sv = H - 13;
  signFace.rect(su, sv, tw + 6, 11, st.sign);
  signFace.rect(su, sv + 10, tw + 6, 1, mix(st.sign, '#ffffff', 0.3));
  signFace.text(st.text, su + 3, sv + 2, st.ink);
  // Roof furniture: AC units, a chimney for the factory, the hat for HQ.
  const roofBox = (x, y, w, d, h, c) => iso.box(x, y, H, w, d, h, { top: c[0], left: c[1], right: c[2] });
  if (id === 'checks') {
    roofBox(W - 30, 6, 10, 10, 26, ['#8a8f9f', '#b8bcc8', '#8a8f9f']);
    roofBox(W - 30, 6, 10, 10, 28, ['#5a5f6f', '#5a5f6f', '#5a5f6f']);
    roofBox(20, 10, 14, 10, 8, ['#c3cad8', '#9aa3b5', '#6f7890']);
  } else if (id === 'hq') {
    paintHat(iso, Math.floor(W / 2) - 4, Math.floor(D / 2) - 4, H);
  } else {
    roofBox(8, 6, 14, 10, 7, ['#c3cad8', '#9aa3b5', '#6f7890']);
    if (W > 70) roofBox(W - 26, D - 20, 10, 10, 5, ['#c3cad8', '#9aa3b5', '#6f7890']);
  }
  iso.pix.outline(INK);
  return { pix: iso.pix, ax: iso.ox, ay: iso.oy };
}

// The crew's logo: a fedora. Drawn as a small solid on the HQ roof.
function paintHat(iso, X, Y, Z) {
  for (let a = -14; a <= 14; a++) for (let b = -10; b <= 10; b++) {
    if ((a * a) / 196 + (b * b) / 100 > 1) continue;
    iso.plot(X + a, Y + b, Z + 4, (a + b) > 6 ? '#5a3790' : '#7a4fb0');
    iso.plot(X + a, Y + b, Z + 3, '#4a2a78');
  }
  for (let z = 5; z < 20; z++) for (let a = -8; a <= 8; a++) for (let b = -6; b <= 6; b++) {
    if ((a * a) / 64 + (b * b) / 36 > 1 - (z > 16 ? (z - 16) * 0.15 : 0)) continue;
    const band = z >= 6 && z <= 8;
    iso.plot(X + a, Y + b, Z + z, band ? '#ffd85a' : a + b > 4 ? '#6a40a0' : '#8a5cc6');
  }
}

// ---- Props --------------------------------------------------------------------------------------------------------
// A prop sprite covers one tile (or `w × d` tiles); its anchor is where the tile's back corner lands.
function propIso(w = 1, d = 1, height = 48) {
  const W = w * TILE; const D = d * TILE;
  return new Iso(W + D + 8, Math.ceil((W + D) / 2) + height + 8, D + 4, height + 4);
}
const done = (iso) => { iso.pix.outline(INK); return { pix: iso.pix, ax: iso.ox, ay: iso.oy }; };
const solid = (top, left, right) => ({ top, left, right });

export function paintProp(p, frame = 0, { active = false } = {}) {
  const iso = propIso(p.kind === 'van' ? 2 : 1, 1, 56);
  switch (p.kind) {
    case 'desk': {
      iso.box(2, 3, 0, 12, 9, 8, solid('#c58a52', '#a8703f', '#8c5a30'));
      iso.box(3, 4, 0, 2, 2, 8, solid('#6c432b', '#6c432b', '#6c432b'));
      if (p.variant === 'laptop') {
        iso.box(5, 6, 9, 7, 5, 1, solid('#5d6680', '#4a5268', '#3a4054'));
        for (let a = 0; a < 7; a++) for (let z = 0; z < 6; z++) iso.plot(5 + a, 6, 10 + z, z === 0 ? '#3a4054' : active ? (frame % 2 && z === 3 ? '#9ff0c0' : '#6fd6a0') : '#7aa0d8');
      } else {
        iso.box(4, 5, 9, 6, 5, 1, solid(P.paper, '#e6dfcc', '#d6cfbb'));
        iso.box(9, 7, 9, 3, 3, 3, solid('#e2574c', '#b73a33', '#9c3a36'));
        iso.box(10, 4, 9, 2, 2, 5, solid('#f2b544', '#d0952c', '#b07a20'));
      }
      break;
    }
    case 'bossdesk':
      iso.box(1, 2, 0, 14, 12, 9, solid('#8a5a3a', '#6c432b', '#55331f'));
      iso.box(3, 4, 10, 7, 5, 1, solid(P.paper, '#e6dfcc', '#d6cfbb'));
      iso.box(11, 3, 10, 2, 2, 7, solid('#f2b544', '#d0952c', '#b07a20'));
      iso.box(10, 2, 17, 4, 4, 2, solid('#ffe08a', '#f2b544', '#d0952c'));
      break;
    case 'drafting':
      iso.box(6, 6, 0, 2, 2, 10, solid('#6c432b', '#6c432b', '#55331f'));
      for (let a = 0; a < 14; a++) for (let b = 0; b < 12; b++) iso.plot(1 + a, 2 + b, 10 + Math.floor((12 - b) / 2), b === 0 || a === 0 || a === 13 ? '#8a5a3a' : (a + b) % 9 === 0 ? '#9fc4ff' : '#f3f6ff');
      break;
    case 'machine': {
      iso.box(1, 1, 0, 14, 11, 22, solid('#7c8498', '#a3abbe', '#7c8498'));
      const f = iso.wall('left', 1, 1, 14, 11);
      f.rect(2, 10, 10, 8, '#22263a');
      const lights = active ? ['#4cc26a', '#f2b544', '#4cc26a', '#5fb8e8'] : ['#3a4054', '#3a4054', '#3a4054', '#3a4054'];
      for (let i = 0; i < 4; i++) f.rect(3 + i * 2 + (i > 1 ? 1 : 0), 14 - (i % 2) * 2, 1, 1, active && (frame + i) % 3 === 0 ? '#ffffff' : lights[i]);
      f.rect(3, 11, 8, 1, active ? (frame % 2 ? '#8dffb0' : '#4cc26a') : '#4a5268');
      iso.box(4, 3, 22, 6, 6, 3, solid(active ? (frame % 2 ? '#e2574c' : '#ff8a7a') : '#9aa3b5', '#6f7890', '#5d6680'));
      break;
    }
    case 'belt':
      iso.box(0, 3, 0, 16, 10, 5, (f, u, v) => (f === 'top' ? ((u + (active ? frame * 2 : 0)) % 4 === 0 ? '#5a5f6f' : '#3f4352') : f === 'left' ? '#6f7890' : '#5d6680'));
      if (p.end) iso.box(12, 3, 5, 3, 10, 4, solid('#e2574c', '#b73a33', '#9c3a36'));
      break;
    case 'outbox':
      iso.box(2, 2, 0, 12, 12, 14, solid('#4f7fe0', '#3a64c0', '#2f52a0'));
      iso.box(3, 3, 14, 10, 10, 1, solid('#2f52a0', '#2f52a0', '#2f52a0'));
      iso.wall('left', 2, 2, 12, 12).text('', 0, 0, P.white);
      iso.wall('left', 2, 2, 12, 12).rect(3, 5, 6, 2, '#ffffff');
      break;
    case 'delivered':
      iso.box(1, 1, 0, 14, 14, 3, solid('#c58a52', '#a8703f', '#8c5a30'));
      break;
    case 'van': {
      iso.box(4, 2, 3, 22, 12, 16, solid('#f7f3e8', '#e8e1d0', '#d0c8b4'));
      iso.box(26, 3, 3, 6, 11, 10, solid('#5fb8e8', '#4a9bd0', '#3f8fc8'));
      const side = iso.wall('left', 4, 2, 22, 12);
      side.rect(3, 5, 16, 6, '#c9544f');
      side.text('', 0, 0, P.white);
      for (const x of [8, 26]) iso.box(x, 12, 0, 4, 3, 5, solid('#2b2235', '#2b2235', '#2b2235'));
      break;
    }
    case 'table':
      iso.box(7, 7, 0, 2, 2, 9, solid('#6c432b', '#6c432b', '#55331f'));
      for (let a = -6; a <= 6; a++) for (let b = -6; b <= 6; b++) if (a * a + b * b <= 36) iso.plot(8 + a, 8 + b, 9, a + b > 4 ? '#e2cfaa' : '#f7ecd6');
      iso.box(8, 8, 9, 1, 1, 22, solid('#ffffff', '#d8d8d8', '#b8b8b8'));
      for (let a = -10; a <= 10; a++) for (let b = -10; b <= 10; b++) {
        const r = Math.hypot(a, b);
        if (r > 10) continue;
        const ang = Math.atan2(b, a);
        const stripe = Math.floor(((ang + Math.PI) / (Math.PI * 2)) * 8) % 2;
        iso.plot(8 + a, 8 + b, 30 + Math.round((10 - r) * 0.5), stripe ? '#ffffff' : (p.umbrella === 'teal' ? '#3fb8a8' : '#e2574c'));
      }
      break;
    case 'menu':
      for (let z = 0; z < 16; z++) for (let a = 0; a < 10; a++) iso.plot(3 + a, 8 + Math.floor(z / 4), z, z === 15 || a === 0 || a === 9 ? '#8a5a3a' : '#2f3a35');
      for (let a = 2; a < 8; a++) for (const z of [11, 8, 5]) if (noise(a, z) > 0.3) iso.plot(3 + a, 8 + Math.floor(z / 4), z, '#f7f3e8');
      break;
    case 'lamp':
      iso.box(7, 7, 0, 3, 3, 2, solid('#3a4054', '#3a4054', '#2b2235'));
      iso.box(8, 8, 2, 1, 1, 26, solid('#4a5268', '#4a5268', '#3a4054'));
      iso.box(6, 6, 28, 5, 5, 6, solid('#3a4054', '#ffe08a', '#f2b544'));
      iso.box(7, 7, 34, 3, 3, 1, solid('#3a4054', '#3a4054', '#3a4054'));
      break;
    case 'flag': {
      iso.box(7, 7, 0, 3, 3, 3, solid('#c3cad8', '#9aa3b5', '#6f7890'));
      iso.box(8, 8, 3, 1, 1, 40, solid('#c3cad8', '#c3cad8', '#9aa3b5'));
      const f = iso.wall('left', 8, 8, 1, 1);
      for (let u = 1; u < 14; u++) for (let v = 30; v < 40; v++) {
        const wave = Math.round(Math.sin((u + frame * 2) / 3) * 1);
        const emblem = Math.abs(u - 7) + Math.abs(v - 35) < 3;
        iso.plot(8 + u, 8, v + wave, emblem ? '#ffd85a' : u % 5 === 0 ? '#6a40a0' : '#7a4fb0');
      }
      void f;
      break;
    }
    case 'tree': return paintTree(p.variant ?? 0);
    case 'bush': {
      const pix = new Pix(26, 18);
      blob(pix, 13, 11, 10, 7, ['#4f9140', '#62ab48', '#79c25a', '#8ed36c'], 21);
      pix.outline(INK);
      return { pix, ax: 13, ay: 1 };
    }
    case 'flowers': {
      for (let i = 0; i < 26; i++) {
        const a = 2 + Math.floor(noise(i, 1) * 12); const b = 2 + Math.floor(noise(i, 2) * 12);
        iso.plot(a, b, 1, '#4f9140');
        iso.plot(a, b, 2, ['#ff7aa8', '#ffd85a', '#ffffff', '#b48cff', '#ff8a5a'][i % 5]);
      }
      return { pix: iso.pix, ax: iso.ox, ay: iso.oy };
    }
    case 'bench': return paintBench(p.dir);
    case 'dog': {
      const pix = new Pix(22, 14);
      blob(pix, 11, 9, 8, 4 + (frame % 2), ['#8a5a3a', '#b07849', '#cf9560', '#e3b07a'], 4);
      pix.rect(16, 6, 4, 4, '#b07849'); pix.rect(18, 5, 2, 2, '#8a5a3a'); pix.rect(19, 8, 1, 1, INK);
      pix.outline(INK);
      return { pix, ax: 11, ay: 3 };
    }
    default:
  }
  return done(iso);
}

function paintBench(dir = 'sw') {
  const iso = propIso(1, 1, 30);
  const seat = solid('#e0a060', '#c08048', '#a06838');
  const legs = solid('#3a4054', '#3a4054', '#2b2235');
  // The bench runs across the direction its sitter faces; its back is on the far side.
  const along = dir === 'se' || dir === 'nw' ? 'y' : 'x';
  if (along === 'x') {
    for (const x of [2, 12]) iso.box(x, 6, 0, 2, 4, 5, legs);
    iso.box(2, 6, 5, 12, 4, 2, seat);
    const backY = dir === 'sw' ? 5 : 10;
    iso.box(2, backY, 7, 12, 1, 5, seat);
  } else {
    for (const y of [2, 12]) iso.box(6, y, 0, 4, 2, 5, legs);
    iso.box(6, 2, 5, 4, 12, 2, seat);
    const backX = dir === 'se' ? 5 : 10;
    iso.box(backX, 2, 7, 1, 12, 5, seat);
  }
  return done(iso);
}

// A soft round mass of leaves: light from the upper left, a dithered edge between tones.
function blob(pix, cx, cy, rx, ry, tones, seed) {
  for (let y = cy - ry; y <= cy + ry; y++) for (let x = cx - rx; x <= cx + rx; x++) {
    const dx = (x - cx) / rx; const dy = (y - cy) / ry;
    const r = dx * dx + dy * dy;
    if (r > 1) continue;
    const light = -dx * 0.6 - dy * 0.8 + (noise(x, y, seed) - 0.5) * 0.5;
    const t = light > 0.55 ? 3 : light > 0 ? 2 : light > -0.6 ? 1 : 0;
    pix.set(x, y, tones[t]);
  }
}

function paintTree(variant) {
  const pix = new Pix(34, 52);
  // Trunk and a shadow on the grass.
  for (let y = 44; y < 49; y++) for (let x = 9; x < 26; x++) if (((x - 17) / 8) ** 2 + ((y - 46.5) / 2.5) ** 2 <= 1) pix.set(x, y, '#00000030');
  pix.rect(15, 32, 4, 14, '#8a5a3a'); pix.rect(15, 32, 1, 14, '#a8703f'); pix.rect(18, 32, 1, 14, '#6c432b');
  const tones = [['#3f7f38', '#4f9140', '#62ab48', '#8ed36c'], ['#3a7a48', '#4a8f58', '#5fab6a', '#86cf8a'], ['#4a7f30', '#5f9a3a', '#79b84a', '#a0d86a']][variant];
  if (variant === 1) {
    for (let i = 0; i < 3; i++) blob(pix, 17, 30 - i * 9, 13 - i * 3, 7 - i, tones, 30 + i);
  } else {
    blob(pix, 17, 22, 15, 14, tones, 11 + variant);
    blob(pix, 12, 17, 7, 6, tones, 12);
    blob(pix, 22, 15, 6, 5, tones, 13);
  }
  pix.outline(INK);
  return { pix, ax: 17, ay: 38 };
}

// Water and stone, three frames of the jet.
export function paintFountain(frame = 0) {
  const iso = new Iso(2 * 32 + 8, 32 + 64, 32 + 4, 60);
  const cx = 16; const cy = 16;
  for (let a = 0; a < 32; a++) for (let b = 0; b < 32; b++) {
    const r = Math.hypot(a + 0.5 - cx, b + 0.5 - cy);
    if (r > 15) continue;
    if (r > 12.5) { for (let z = 0; z < 6; z++) iso.plot(a, b, z, z === 5 ? '#efe8f4' : (a + b > 30 ? '#b9aec6' : '#d6cde0')); continue; }
    const sparkle = noise(a, b, frame) > 0.93;
    iso.plot(a, b, 3, sparkle ? P.waterLight : r < 4 ? '#7fcaf0' : (a + b + frame * 3) % 11 === 0 ? '#7fcaf0' : P.water);
  }
  iso.box(14, 14, 3, 4, 4, 12, solid('#efe8f4', '#d6cde0', '#b9aec6'));
  for (let a = -5; a <= 5; a++) for (let b = -5; b <= 5; b++) if (a * a + b * b <= 25) iso.plot(16 + a, 16 + b, 15, a * a + b * b > 16 ? '#d6cde0' : P.water);
  for (let z = 16; z < 26 + frame; z++) { iso.plot(16, 16, z, P.waterLight); iso.plot(15, 16, z, '#7fcaf0'); }
  for (let i = 0; i < 6; i++) {
    const ang = (i / 6) * Math.PI * 2 + frame * 0.4;
    iso.plot(16 + Math.round(Math.cos(ang) * 4), 16 + Math.round(Math.sin(ang) * 4), 18 + ((i + frame) % 3), P.waterLight);
  }
  iso.pix.outline(INK);
  return { pix: iso.pix, ax: iso.ox, ay: iso.oy };
}

// The package standing for a task's change: cardboard, with its review status stamped on it.
export function paintPackage(tone = 'plain') {
  const iso = new Iso(26, 24, 12, 13);
  const box = tone === 'sealed' ? solid('#b48cff', '#9a6ee6', '#7f55c8') : solid('#e0b07a', P.cardboard, P.cardboardDark);
  iso.box(0, 0, 0, 10, 10, 8, box);
  for (let a = 0; a < 10; a++) iso.plot(a, 4, 8, tone === 'sealed' ? '#ffd85a' : P.tape);
  for (let a = 0; a < 10; a++) iso.plot(a, 5, 8, tone === 'sealed' ? '#ffd85a' : P.tape);
  const f = iso.wall('left', 0, 0, 10, 10);
  if (tone === 'approved') { f.px(3, 3, P.green); f.px(4, 2, P.green); f.px(5, 3, P.green); f.px(6, 4, P.green); f.px(7, 5, P.green); }
  if (tone === 'rejected') for (let i = 0; i < 5; i++) { f.px(3 + i, 2 + i, P.red); f.px(7 - i, 2 + i, P.red); }
  if (tone === 'sealed') { f.rect(4, 2, 3, 3, '#ffd85a'); f.px(5, 5, '#ffd85a'); }
  iso.pix.outline(INK);
  return { pix: iso.pix, ax: iso.ox, ay: iso.oy };
}

// ---- Icons (shown above heads) ------------------------------------------------------------------------------------
const ICON_ART = {
  code: ['.........', '..#...#..', '.#.....#.', '#...#...#', '.#..#..#.', '..#.#.#..', '....#....', '.........', '.........'],
  search: ['.........', '..###....', '.#...#...', '.#...#...', '.#...#...', '..####...', '.....##..', '......##.', '.........'],
  gear: ['....#....', '.#.###.#.', '..#####..', '.##...##.', '###...###', '.##...##.', '..#####..', '.#.###.#.', '....#....'],
  clock: ['..#####..', '.#.....#.', '#...#...#', '#...#...#', '#...###.#', '#.......#', '#.......#', '.#.....#.', '..#####..'],
  check: ['.........', '........#', '.......##', '#.....##.', '##...##..', '.##.##...', '..###....', '...#.....', '.........'],
  cross: ['.........', '.##...##.', '..##.##..', '...###...', '...###...', '..##.##..', '.##...##.', '.........', '.........'],
  alert: ['....#....', '...###...', '...###...', '...###...', '....#....', '....#....', '.........', '....#....', '.........'],
  question: ['..####...', '.#....#..', '......#..', '.....#...', '....#....', '....#....', '.........', '....#....', '.........'],
  wrench: ['.....##..', '....#..#.', '....#.#..', '...###...', '..###....', '.###.....', '###......', '##.......', '.........'],
  lock: ['...###...', '..#...#..', '..#...#..', '.#######.', '.#######.', '.###.###.', '.###.###.', '.#######.', '.........'],
  zzz: ['.........', '....####.', '......#..', '.....#...', '....####.', '####.....', '..#......', '.#.......', '####.....'],
  doc: ['.#####...', '.#...##..', '.#.....#.', '.#.###.#.', '.#.....#.', '.#.###.#.', '.#.....#.', '.#######.', '.........'],
  pencil: ['......##.', '.....#.##', '....#.##.', '...#.#...', '..#.#....', '.#.#.....', '##.......', '#........', '.........'],
  sync: ['..####...', '.#....#..', '#.....###', '#......#.', '.#......#', '###.....#', '..#....#.', '...####..', '.........'],
  upload: ['....#....', '...###...', '..#####..', '....#....', '....#....', '....#....', '.........', '.#######.', '.........'],
  stop: ['..#####..', '.#######.', '#########', '##.....##', '##.....##', '#########', '.#######.', '..#####..', '.........'],
  eye: ['.........', '..#####..', '.#.....#.', '#..###..#', '#..###..#', '.#.....#.', '..#####..', '.........', '.........'],
  coffee: ['..#.#....', '...#.#...', '.........', '.######..', '.#....###', '.#....#.#', '.#....###', '..####...', '.........'],
};
export const ICON_COLORS = {
  code: '#4f7fe0', search: '#2f9a8a', gear: '#6f7890', clock: '#7b6ad0', check: '#2f9a4c', cross: '#c93a33', alert: '#e0532c', question: '#e0532c',
  wrench: '#b07a20', lock: '#7a4fb0', zzz: '#6f7890', doc: '#5a6380', pencil: '#b07a20', sync: '#3a7fd0', upload: '#3a7fd0', stop: '#c93a33', eye: '#7a4fb0', coffee: '#8a5a3a',
};
export function paintIcon(name) {
  const art = ICON_ART[name];
  const pix = new Pix(9, 9);
  if (art) art.forEach((row, y) => [...row].forEach((c, x) => { if (c === '#') pix.set(x, y, ICON_COLORS[name]); }));
  return pix;
}
export const ICONS = Object.keys(ICON_ART);

// ---- Characters ---------------------------------------------------------------------------------------------------
// A character frame is 24 × 34 with the feet at (12, 31). Characters are drawn facing the lower right (front) or the
// upper right (back); the left-facing directions are mirror images.
export const CHAR_W = 24;
export const CHAR_H = 34;
export const FOOT_X = 12;
export const FOOT_Y = 31;

const SKINS = [['#f6d2b4', '#e2b493'], ['#e8b38a', '#cf966c'], ['#c98d62', '#ab7048'], ['#8d5a3b', '#734429'], ['#f3c9a0', '#dcae85']];
const HAIRS = [['#3a2a24', '#2a1c18'], ['#6b4226', '#55331d'], ['#c88a3a', '#a86e28'], ['#e2c27a', '#c4a25a'], ['#2b2b38', '#1c1c26'], ['#b8452e', '#953520'], ['#9a9aa8', '#7c7c8a']];
const ROLE_LOOK = {
  boss: { tops: [['#2f3550', '#232840']], bottoms: ['#2f3550'], hat: 'fedora', hatColors: ['#8a6a4a'], item: 'clipboard', tie: '#e2574c' },
  orchestrator: { tops: [['#3fb8a8', '#2f9a8a'], ['#4fa0e0', '#3a84c4']], bottoms: ['#3a4054', '#4a4a5a'], hat: 'headset', item: 'docs', bag: '#a8703f' },
  driver: { tops: [['#f2b544', '#d0952c'], ['#e2774c', '#c45a33'], ['#7ac05a', '#5ea443'], ['#4f9fe0', '#3a84c4'], ['#d0705a', '#b05540']], bottoms: ['#5a4a3a', '#3a4054'], hat: 'cap', item: 'package' },
  coder: { tops: [['#7a6ad0', '#5f50b4'], ['#e2574c', '#c03e35'], ['#3fb8a8', '#2f9a8a'], ['#f08a3c', '#d06e25'], ['#5a6380', '#454d68'], ['#e070a0', '#c05080']], bottoms: ['#3a5080', '#2f3550', '#4a4a5a'], hat: 'headphones', item: 'laptop' },
  reviewer: { tops: [['#2f9a8a', '#237a6e'], ['#b04a7a', '#8f3a62'], ['#5a6fc0', '#4558a0'], ['#c0703a', '#a0582a']], bottoms: ['#5a4a6a', '#3a4054', '#6a4a3a'], hat: 'glasses', item: 'clipboard' },
  mechanic: { tops: [['#f08a3c', '#d06e25']], bottoms: ['#f08a3c'], hat: 'hardhat', item: 'wrench' },
};
const HAIR_STYLES = ['short', 'spiky', 'bun', 'long', 'curly', 'bald'];

// A stable look for a character from its role and a seed: skin, hair, clothes, the role's accessory.
export function makeLook(role, seed) {
  const r = ROLE_LOOK[role] ?? ROLE_LOOK.driver;
  const pick = (list, salt) => list[Math.floor(noise(seed % 10007, salt, seed >>> 14) * list.length)];
  const style = role === 'boss' ? 'short' : pick(HAIR_STYLES, 3);
  return {
    role, skin: pick(SKINS, 1), hair: pick(HAIRS, 2), style, top: pick(r.tops, 4), bottom: pick(r.bottoms, 5),
    shoes: pick(['#3a2a24', '#2b2b38', '#f7f3e8', '#8a4a3a'], 6), hat: r.hat, hatColor: pick(r.hatColors ?? [pick(['#e2574c', '#4f7fe0', '#f2b544', '#3fb8a8', '#7a4fb0'], 7)], 8),
    item: r.item, tie: r.tie, bag: r.bag, beard: role === 'boss' || (role !== 'reviewer' && noise(seed, 9) < 0.15),
  };
}

// Animations: each frame names a body pose, the arms, the legs, a vertical bob and the facial expression.
// `back` lists the frames for the back view where it differs (only walking, standing and sitting have one).
export const ANIMS = {
  idle: { fps: 2, frames: [{}, { bob: 1 }] },
  walk: { fps: 8, frames: [{ legs: 'a', arms: 'swingA' }, { legs: 'pass', bob: -1 }, { legs: 'b', arms: 'swingB' }, { legs: 'pass', bob: -1 }] },
  run: { fps: 12, frames: [{ legs: 'a', arms: 'swingA', lean: 1 }, { legs: 'pass', bob: -2, lean: 1 }, { legs: 'b', arms: 'swingB', lean: 1 }, { legs: 'pass', bob: -2, lean: 1 }] },
  carry: { fps: 8, frames: [{ legs: 'a', arms: 'carry' }, { legs: 'pass', arms: 'carry', bob: -1 }, { legs: 'b', arms: 'carry' }, { legs: 'pass', arms: 'carry', bob: -1 }] },
  hold: { fps: 2, frames: [{ arms: 'carry' }, { arms: 'carry', bob: 1 }] },
  sit: { fps: 1.5, frames: [{ body: 'sit' }, { body: 'sit', bob: 1 }] },
  type: { fps: 6, frames: [{ body: 'sit', arms: 'typeA' }, { body: 'sit', arms: 'typeB' }] },
  read: { fps: 1.5, frames: [{ arms: 'read' }, { arms: 'read', bob: 1 }] },
  operate: { fps: 4, frames: [{ arms: 'typeA' }, { arms: 'typeB' }] },
  stamp: { fps: 5, frames: [{ arms: 'stampUp' }, { arms: 'stampDown' }] },
  cheer: { fps: 5, frames: [{ arms: 'up', eyes: 'happy' }, { arms: 'up', bob: -3, eyes: 'happy', legs: 'pass' }] },
  worry: { fps: 3, frames: [{ arms: 'head', eyes: 'worried' }, { arms: 'head', eyes: 'worried', bob: 1 }] },
  frustrated: { fps: 4, frames: [{ arms: 'head', eyes: 'worried' }, { arms: 'head', eyes: 'worried', lean: -1 }] },
  talk: { fps: 4, frames: [{ arms: 'talkA', mouth: 'open' }, { arms: 'talkB' }] },
  drink: { fps: 1.5, frames: [{ arms: 'cupDown' }, { arms: 'cup', eyes: 'closed' }] },
  watch: { fps: 2, frames: [{ arms: 'watch', eyes: 'down' }] },
  tap: { fps: 4, frames: [{ legs: 'tap' }, {}] },
  look: { fps: 1, frames: [{ eyes: 'left' }, { eyes: 'left' }] },
  stretch: { fps: 2, frames: [{ arms: 'up', eyes: 'closed' }, { arms: 'up', eyes: 'closed', bob: -1 }] },
  glasses: { fps: 2, frames: [{ arms: 'glasses' }] },
  sleep: { fps: 1, frames: [{ eyes: 'closed', bob: 1 }, { eyes: 'closed', bob: 2 }] },
  repair: { fps: 4, frames: [{ body: 'crouch', arms: 'wrenchA' }, { body: 'crouch', arms: 'wrenchB' }] },
};
// Animations with a drawn back view; the others turn toward the viewer.
export const BACK_ANIMS = new Set(['idle', 'walk', 'run', 'carry', 'hold', 'sit', 'operate', 'type', 'repair', 'read', 'sleep', 'stamp', 'talk', 'drink', 'glasses', 'watch', 'look', 'stretch', 'tap']);

// One frame of a character, as a fresh buffer.
export function paintCharacter(look, anim, index = 0, view = 'front', seated = false) {
  const def = ANIMS[anim] ?? ANIMS.idle;
  const f = { body: 'stand', arms: 'down', legs: 'idle', bob: 0, lean: 0, eyes: 'open', mouth: 'smile', ...def.frames[index % def.frames.length] };
  if (seated && f.body === 'stand') f.body = 'sit';
  if (f.body === 'sit' && f.legs !== 'idle') f.legs = 'idle';
  const pix = new Pix(CHAR_W, CHAR_H);
  const back = view === 'back';
  const [skin, skinShade] = look.skin; const [hair, hairShade] = look.hair; const [top, topShade] = look.top;
  const sitDrop = f.body === 'sit' ? 4 : f.body === 'crouch' ? 5 : 0;
  const by = f.bob + sitDrop; // body offset
  const R = (x, y, w, h, c) => pix.rect(x, y, w, h, c);
  // Shadow under the feet.
  for (let x = 6; x < 18; x++) for (let y = 30; y < 33; y++) if (((x - 11.5) / 6) ** 2 + ((y - 31.2) / 1.6) ** 2 <= 1) pix.set(x, y, '#00000033');

  // Legs and shoes.
  const pants = look.bottom; const shoe = look.shoes;
  if (f.body === 'sit') {
    if (!back) { R(8, 24, 4, 3, pants); R(12, 24, 4, 3, pants); R(13, 27, 3, 2, pants); R(9, 27, 3, 2, pants); R(13, 29, 4, 1, shoe); R(9, 29, 4, 1, shoe); } else { R(8, 25, 8, 2, pants); }
  } else if (f.body === 'crouch') {
    R(7, 26, 4, 3, pants); R(12, 26, 4, 3, pants); R(7, 29, 4, 1, shoe); R(13, 29, 4, 1, shoe);
  } else {
    const legs = { idle: [[8, 0], [12, 0]], a: [[7, 0], [13, -1]], b: [[9, -1], [12, 0]], pass: [[9, 0], [11, -1]], tap: [[8, 0], [12, -1]] }[f.legs] ?? [[8, 0], [12, 0]];
    const legTop = 22 + f.bob;
    for (const [lx, lift] of legs) {
      R(lx, legTop, 4, 7 - (f.bob < 0 ? f.bob : 0) + lift, pants);
      R(lx + (back ? 0 : 1), 29 + lift, 4, 2, shoe);
    }
    if (look.role === 'boss') { R(legs[0][0], legTop + 5, 4, 1, '#232840'); R(legs[1][0], legTop + 5, 4, 1, '#232840'); }
  }

  // Torso.
  const tx = 7 + f.lean; const ty = 15 + by;
  R(tx, ty, 10, 8, top);
  R(tx + 8, ty, 2, 8, topShade);
  R(tx, ty + 7, 10, 1, topShade);
  if (!back) {
    if (look.tie) { R(tx + 3, ty, 4, 3, '#f7f3e8'); R(tx + 4, ty + 1, 2, 5, look.tie); }
    else if (look.role === 'driver') { R(tx + 2, ty + 2, 3, 3, '#ffffff'); R(tx + 3, ty + 3, 1, 1, top); }
    else if (look.role === 'coder') { R(tx + 3, ty, 4, 1, topShade); R(tx + 4, ty + 1, 1, 3, '#ffffff88'); }
    else if (look.role === 'mechanic') { R(tx + 2, ty, 2, 8, '#d06e25'); R(tx + 6, ty, 2, 8, '#d06e25'); }
  }
  if (look.bag) { // messenger bag: strap across the chest, bag at the hip
    for (let i = 0; i < 8; i++) pix.set(tx + (back ? 8 - i : 1 + i), ty + i, '#6c432b');
    R(back ? tx - 1 : tx + 7, ty + 5, 4, 4, look.bag);
  }

  // Head.
  const hx = 6 + f.lean; const hy = 3 + by;
  R(hx + 1, hy, 10, 12, skin); R(hx, hy + 1, 12, 10, skin);
  R(hx + 10, hy + 2, 2, 8, skinShade);
  // Hair.
  const H = (x, y, w, h) => R(hx + x, hy + y, w, h, hair);
  if (look.style !== 'bald') {
    H(1, 0, 10, 3); H(0, 1, 12, 2);
    if (back) { H(0, 0, 12, 10); R(hx + 10, hy + 2, 2, 8, hairShade); } else { H(0, 2, 3, 6); H(3, 3, 2, 1); }
    if (look.style === 'spiky') { H(2, -1, 2, 1); H(6, -1, 2, 1); H(9, -1, 1, 1); }
    if (look.style === 'bun') { H(4, -3, 4, 3); R(hx + 6, hy - 3, 2, 3, hairShade); }
    if (look.style === 'long') { H(0, 2, 2, 11); if (back) H(0, 9, 12, 4); else H(10, 2, 2, 4); }
    if (look.style === 'curly') { for (let i = 0; i < 12; i += 2) H(i, -1, 1, 1); H(-1, 2, 1, 5); H(12, 2, 1, 3); }
  } else { R(hx + 1, hy, 10, 1, skinShade); }
  if (!back) {
    // Face: looking toward the lower right.
    const ey = hy + 6;
    const eye = (x) => {
      if (f.eyes === 'closed' || f.eyes === 'happy') R(x, ey + (f.eyes === 'happy' ? 0 : 1), 2, 1, INK);
      else if (f.eyes === 'down') R(x, ey + 1, 1, 1, INK);
      else R(x + (f.eyes === 'left' ? -2 : 0), ey, 1, 2, INK);
    };
    eye(hx + 6); eye(hx + 9);
    if (f.eyes === 'worried') { R(hx + 5, ey - 2, 2, 1, hairShade); R(hx + 9, ey - 2, 2, 1, hairShade); }
    R(hx + 4, ey + 1, 1, 2, skinShade); // ear shadow
    if (f.mouth === 'open' || f.eyes === 'happy') R(hx + 7, ey + 4, 3, 2, '#8a3a3a'); else if (f.eyes === 'worried') R(hx + 7, ey + 4, 3, 1, INK); else R(hx + 7, ey + 4, 3, 1, skinShade);
    R(hx + 9, ey + 2, 2, 1, '#ff9a9a66'); // cheek
    if (look.beard) { R(hx + 5, ey + 5, 7, 2, hairShade); R(hx + 6, ey + 3, 5, 1, hairShade); }
  }
  // Role headgear.
  const hc = look.hatColor;
  if (look.hat === 'fedora') {
    R(hx - 2, hy + 2, 16, 2, hc); R(hx + 1, hy - 3, 10, 5, hc); R(hx + 1, hy + 0, 10, 1, '#3a2a24'); R(hx + 2, hy - 4, 8, 1, '#a88664');
  } else if (look.hat === 'cap') {
    R(hx, hy - 1, 12, 4, hc); R(hx + 1, hy - 2, 10, 1, hc);
    if (back) R(hx + 4, hy + 2, 4, 1, '#00000044'); else R(hx + 8, hy + 2, 6, 2, hc), R(hx + 8, hy + 3, 6, 1, '#00000033');
  } else if (look.hat === 'hardhat') {
    R(hx, hy - 2, 12, 4, '#ffd85a'); R(hx - 1, hy + 2, 14, 1, '#f2b544'); R(hx + 5, hy - 2, 2, 4, '#fff0a0');
  } else if (look.hat === 'headphones') {
    R(hx + 1, hy - 1, 10, 1, '#3a4054');
    if (back) { R(hx - 1, hy + 5, 2, 4, '#3a4054'); R(hx + 11, hy + 5, 2, 4, '#3a4054'); } else { R(hx + 1, hy + 4, 3, 5, '#3a4054'); R(hx + 2, hy + 5, 1, 3, '#e2574c'); }
  } else if (look.hat === 'headset') {
    R(hx + 1, hy - 1, 10, 1, '#3a4054');
    if (!back) { R(hx + 1, hy + 4, 3, 4, '#3a4054'); R(hx + 3, hy + 8, 1, 2, '#3a4054'); R(hx + 4, hy + 10, 4, 1, '#3a4054'); R(hx + 8, hy + 10, 1, 1, '#e2574c'); } else { R(hx - 1, hy + 5, 2, 3, '#3a4054'); R(hx + 11, hy + 5, 2, 3, '#3a4054'); }
  } else if (look.hat === 'glasses' && !back) {
    R(hx + 5, hy + 5, 3, 3, INK); R(hx + 9, hy + 5, 3, 3, INK); R(hx + 6, hy + 6, 1, 1, '#bfe6ff'); R(hx + 10, hy + 6, 1, 1, '#bfe6ff'); R(hx + 8, hy + 6, 1, 1, INK);
  }

  // Arms and hands, with the item the pose holds.
  const ax = tx; const ay = ty;
  const arm = (x, y, w, h) => R(x, y, w, h, topShade);
  const hand = (x, y) => R(x, y, 2, 2, skin);
  const leftArm = () => { arm(ax - 2, ay + 1, 2, 6); hand(ax - 2, ay + 7); };
  const rightArm = () => { arm(ax + 10, ay + 1, 2, 6); hand(ax + 10, ay + 7); };
  switch (f.arms) {
    case 'swingA': arm(ax - 2, ay + 1, 2, 5); hand(ax - 1, ay + 6); arm(ax + 10, ay + 1, 2, 6); hand(ax + 10, ay + 7); break;
    case 'swingB': arm(ax - 2, ay + 1, 2, 6); hand(ax - 2, ay + 7); arm(ax + 10, ay + 1, 2, 5); hand(ax + 9, ay + 6); break;
    case 'carry': if (back) { arm(ax - 2, ay + 1, 2, 4); arm(ax + 10, ay + 1, 2, 4); } else { arm(ax - 1, ay + 2, 2, 4); arm(ax + 9, ay + 2, 2, 4); hand(ax + 2, ay + 5); hand(ax + 7, ay + 5); } break;
    case 'typeA': case 'typeB': {
      const up = f.arms === 'typeA' ? 0 : 1;
      if (back) { arm(ax - 1, ay + 1, 2, 5); arm(ax + 9, ay + 1, 2, 5); } else { arm(ax + 1, ay + 3, 3, 3); arm(ax + 8, ay + 3, 3, 3); hand(ax + 3, ay + 5 + up); hand(ax + 8, ay + 6 - up); }
      break;
    }
    case 'read': {
      if (back) { arm(ax - 1, ay + 1, 2, 5); arm(ax + 9, ay + 1, 2, 5); break; }
      const clip = look.item === 'clipboard';
      R(ax + 2, ay - 1, 8, 9, clip ? '#a8703f' : P.paper);
      R(ax + 3, ay, 6, 7, P.paper);
      for (let i = 1; i < 6; i += 2) R(ax + 4, ay + i, 4, 1, '#b8c0d0');
      if (clip) R(ax + 4, ay - 2, 4, 2, '#9aa3b5');
      hand(ax + 1, ay + 5); hand(ax + 9, ay + 5);
      break;
    }
    case 'stampUp': leftArm(); if (back) { arm(ax + 10, ay - 4, 2, 5); break; } arm(ax + 10, ay - 4, 2, 5); hand(ax + 10, ay - 6); R(ax + 9, ay - 11, 4, 3, '#6c432b'); R(ax + 10, ay - 8, 2, 2, '#3a2a24'); break;
    case 'stampDown': leftArm(); arm(ax + 9, ay + 3, 3, 3); hand(ax + 11, ay + 6); R(ax + 11, ay + 7, 4, 2, '#6c432b'); R(ax + 12, ay + 4, 2, 3, '#3a2a24'); break;
    case 'up': arm(ax - 2, ay - 6, 2, 7); hand(ax - 3, ay - 8); arm(ax + 10, ay - 6, 2, 7); hand(ax + 11, ay - 8); break;
    case 'head': arm(ax - 2, ay - 3, 2, 5); hand(hx - 1, hy + 3); arm(ax + 10, ay - 3, 2, 5); hand(hx + 11, hy + 3); break;
    case 'talkA': leftArm(); arm(ax + 10, ay + 1, 2, 3); hand(ax + 12, ay - 1); break;
    case 'talkB': leftArm(); arm(ax + 10, ay + 1, 2, 4); hand(ax + 12, ay + 1); break;
    case 'cup': case 'cupDown': {
      leftArm();
      if (back) { arm(ax + 10, ay + 1, 2, 4); break; }
      const raised = f.arms === 'cup';
      arm(ax + 8, ay + (raised ? -1 : 2), 3, raised ? 4 : 4);
      const cx = raised ? hx + 8 : ax + 9; const cy = raised ? hy + 9 : ay + 5;
      R(cx, cy, 4, 4, '#f7f3e8'); R(cx, cy, 4, 1, '#6c432b'); R(cx + 4, cy + 1, 1, 2, '#f7f3e8');
      break;
    }
    case 'watch': rightArm(); if (back) { arm(ax - 1, ay + 1, 2, 4); break; } arm(ax, ay + 2, 5, 2); hand(ax + 5, ay + 1); R(ax + 3, ay + 2, 2, 2, '#f2b544'); break;
    case 'glasses': leftArm(); if (back) { arm(ax + 9, ay - 1, 2, 4); break; } arm(ax + 9, ay - 1, 2, 4); hand(hx + 9, hy + 7); break;
    case 'wrenchA': case 'wrenchB': {
      leftArm();
      const d = f.arms === 'wrenchA' ? 0 : 2;
      arm(ax + 10, ay + 2, 2, 3); hand(ax + 11, ay + 4 + d); R(ax + 13, ay + 1 + d, 2, 6, '#9aa3b5'); R(ax + 12, ay + d, 4, 2, '#c3cad8');
      break;
    }
    default: leftArm(); rightArm();
  }
  pix.outline(INK);
  return pix;
}

// Every prop, building and icon the town uses, for the asset export and the tests.
export const PROP_KINDS = [...new Set(PROPS.map((p) => p.kind))];
export const ANIMATED_PROPS = { machine: 3, belt: 2, flag: 3, dog: 2, desk: 2 };

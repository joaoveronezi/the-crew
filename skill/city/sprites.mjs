// Turns the pixel art (art.mjs buffers) into canvases the renderer can blit, once, and keeps them.
// Characters get one sprite-sheet atlas per look; frames are packed into it the first time they are drawn.
import {
  ANIMS, BACK_ANIMS, CHAR_H, CHAR_W, ICONS, makeLook, paintBuilding, paintCharacter, paintFountain, paintGround, paintIcon, paintPackage, paintProp,
} from './art.mjs';
import { BUILDINGS } from './world.mjs';

function toCanvas(pix) {
  const c = document.createElement('canvas');
  c.width = pix.w; c.height = pix.h;
  c.getContext('2d').putImageData(new ImageData(pix.data, pix.w, pix.h), 0, 0);
  return c;
}
// A sprite: its canvas, where its anchor is, and its pixels for exact hit tests.
const sprite = ({ pix, ax, ay }) => ({ canvas: toCanvas(pix), pix, ax, ay, w: pix.w, h: pix.h });

export class Sprites {
  constructor() {
    const g = paintGround();
    this.ground = { canvas: toCanvas(g.pix), ox: g.ox, oy: g.oy, w: g.pix.w, h: g.pix.h };
    this.buildings = {};
    for (const id of Object.keys(BUILDINGS)) this.buildings[id] = { dark: sprite(paintBuilding(id)), lit: sprite(paintBuilding(id, { lit: true })) };
    this.fountain = [0, 1, 2].map((f) => sprite(paintFountain(f)));
    this.packages = Object.fromEntries(['plain', 'rejected', 'approved', 'sealed'].map((t) => [t, sprite(paintPackage(t))]));
    this.icons = Object.fromEntries(ICONS.map((n) => [n, toCanvas(paintIcon(n))]));
    this.props = new Map();
    this.atlases = new Map();
  }

  // Props are keyed by kind, variant, direction, frame and whether their station is busy.
  prop(p, frame = 0, active = false) {
    const k = `${p.kind}|${p.variant ?? ''}|${p.dir ?? ''}|${p.umbrella ?? ''}|${p.end ? 1 : 0}|${frame}|${active ? 1 : 0}`;
    let s = this.props.get(k);
    if (!s) { s = sprite(paintProp(p, frame, { active })); this.props.set(k, s); }
    return s;
  }

  // A character frame: { canvas, sx, sy, w, h, pix } inside the look's atlas.
  character(lookKey, role, seed, anim, index, view, seated) {
    let atlas = this.atlases.get(lookKey);
    if (!atlas) {
      const canvas = document.createElement('canvas');
      canvas.width = CHAR_W * 16; canvas.height = CHAR_H * 6;
      atlas = { canvas, ctx: canvas.getContext('2d'), look: makeLook(role, seed), frames: new Map(), next: 0 };
      this.atlases.set(lookKey, atlas);
    }
    const v = view === 'back' && BACK_ANIMS.has(anim) ? 'back' : 'front';
    const n = ANIMS[anim]?.frames.length ?? 1;
    const k = `${anim}|${index % n}|${v}|${seated ? 1 : 0}`;
    let f = atlas.frames.get(k);
    if (!f) {
      const pix = paintCharacter(atlas.look, anim, index % n, v, seated);
      const cols = atlas.canvas.width / CHAR_W;
      if (atlas.next >= cols * (atlas.canvas.height / CHAR_H)) this.grow(atlas);
      const sx = (atlas.next % cols) * CHAR_W; const sy = Math.floor(atlas.next / cols) * CHAR_H;
      atlas.ctx.putImageData(new ImageData(pix.data, pix.w, pix.h), sx, sy);
      f = { canvas: atlas.canvas, sx, sy, w: CHAR_W, h: CHAR_H, pix, view: v };
      atlas.frames.set(k, f);
      atlas.next += 1;
    }
    return f;
  }

  grow(atlas) {
    const bigger = document.createElement('canvas');
    bigger.width = atlas.canvas.width; bigger.height = atlas.canvas.height * 2;
    bigger.getContext('2d').drawImage(atlas.canvas, 0, 0);
    for (const f of atlas.frames.values()) f.canvas = bigger;
    atlas.canvas = bigger;
    atlas.ctx = bigger.getContext('2d');
  }

  // Forget characters that left (a run switch), so atlases don't pile up.
  prune(keep) {
    for (const k of this.atlases.keys()) if (!keep.has(k)) this.atlases.delete(k);
  }
}

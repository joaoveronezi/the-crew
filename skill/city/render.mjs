// Draws the city on a canvas: the ground, depth-sorted buildings, props, packages and characters, then the overlays
// (icons, speech bubbles, tags, the selection). Owns the camera and hit testing. Reads the simulation; never edits it.
import { ANIMS, CHAR_H, CHAR_W, FOOT_X, FOOT_Y } from './art.mjs';
import { AREAS, BUILDINGS, PROPS, TILE, areaAt } from './world.mjs';

const ZOOM_MIN = 0.75;
const ZOOM_MAX = 8;
const MAX_BUBBLES = 8;
const STATION_AREA = { code: 'code', review: 'review', checks: 'checks' };

export class Renderer {
  constructor(canvas, sprites, sim) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.sprites = sprites;
    this.sim = sim;
    const g = sprites.ground;
    this.origin = { x: g.ox, y: g.oy };
    this.bounds = { x0: 0, y0: -84, x1: g.w, y1: g.h };
    this.cam = { x: g.w / 2, y: (g.h - 84) / 2, zoom: 2 };
    this.dpr = 1;
    this.drawn = [];
    this.statics = this.buildStatics();
    this.fitted = false;
  }

  // ---- Camera ------------------------------------------------------------------------------------------------------
  resize() {
    const r = this.canvas.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, Math.round(r.width * this.dpr));
    this.canvas.height = Math.max(1, Math.round(r.height * this.dpr));
    if (!this.fitted) this.fill();
  }
  fitZoom() {
    const w = this.bounds.x1 - this.bounds.x0; const h = this.bounds.y1 - this.bounds.y0;
    const z = Math.min(this.canvas.width / w, this.canvas.height / h) * 0.96;
    return Math.max(ZOOM_MIN, Math.floor(z * 4) / 4); // quarter steps keep the pixels close to even
  }
  fit() {
    this.cam = { x: (this.bounds.x0 + this.bounds.x1) / 2, y: (this.bounds.y0 + this.bounds.y1) / 2, zoom: this.fitZoom() };
    this.fitted = true;
  }
  // The opening view: the town's diamond fills the viewport (its empty corners may crop), so characters are readable.
  fill() {
    const w = this.bounds.x1 - this.bounds.x0; const h = this.bounds.y1 - this.bounds.y0;
    const z = Math.min(this.canvas.width / (w * 0.8), this.canvas.height / (h * 0.86));
    this.cam = { x: (this.bounds.x0 + this.bounds.x1) / 2, y: (this.bounds.y0 + this.bounds.y1) / 2 + 6, zoom: Math.max(this.fitZoom(), Math.floor(z * 4) / 4) };
    this.fitted = true;
  }
  zoomAt(factor, px, py) {
    const before = this.toScene(px, py);
    const z = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(this.cam.zoom * factor * 4) / 4));
    this.cam.zoom = z;
    const after = this.toScene(px, py);
    this.cam.x += before.x - after.x;
    this.cam.y += before.y - after.y;
    this.clamp();
  }
  panBy(dx, dy) { this.cam.x -= dx / this.cam.zoom; this.cam.y -= dy / this.cam.zoom; this.clamp(); }
  clamp() {
    this.cam.x = Math.min(this.bounds.x1, Math.max(this.bounds.x0, this.cam.x));
    this.cam.y = Math.min(this.bounds.y1, Math.max(this.bounds.y0, this.cam.y));
  }
  follow(scene, dt) {
    const k = Math.min(1, dt * 4);
    this.cam.x += (scene.x - this.cam.x) * k;
    this.cam.y += (scene.y - this.cam.y) * k;
  }
  toScene(px, py) { return { x: (px - this.canvas.width / 2) / this.cam.zoom + this.cam.x, y: (py - this.canvas.height / 2) / this.cam.zoom + this.cam.y }; }
  toScreen(sx, sy) { return { x: (sx - this.cam.x) * this.cam.zoom + this.canvas.width / 2, y: (sy - this.cam.y) * this.cam.zoom + this.canvas.height / 2 }; }
  // World pixels (and height) → scene pixels.
  project(X, Y, Z = 0) { return { x: this.origin.x + X - Y, y: this.origin.y + Math.floor((X + Y) / 2) - Z }; }
  tileCenter(x, y) { return this.project((x + 0.5) * TILE, (y + 0.5) * TILE); }
  actorScene(a) { const p = this.tileCenter(a.x, a.y); return { x: p.x, y: p.y - 20 }; }

  // ---- What is on the map ------------------------------------------------------------------------------------------
  buildStatics() {
    const items = [];
    for (const [id, b] of Object.entries(BUILDINGS)) items.push({ kind: 'building', id, box: [b.x0, b.x1, b.y0, b.y1], layer: 0 });
    for (const p of PROPS) {
      const w = p.kind === 'van' ? 2 : 1;
      items.push({ kind: 'prop', p, box: [p.x, p.x + w, p.y, p.y + 1], layer: p.kind === 'bench' ? -1 : 0, area: areaAt(p.x, p.y) });
    }
    items.push({ kind: 'fountain', box: [11, 13, 11, 13], layer: 0 });
    return items;
  }

  // ---- A frame -----------------------------------------------------------------------------------------------------
  // view: { status (buildingStatus), selected, highlightTask, hover, now, reduced, stale, taskTags }
  frame(view) {
    const { ctx } = this;
    const now = view.now;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = view.background ?? '#1c2033';
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    const z = this.cam.zoom;
    const blit = (img, sx, sy, sw, sh, x, y, flip = false) => {
      const p = this.toScreen(x, y);
      const dx = Math.round(p.x); const dy = Math.round(p.y);
      const dw = Math.round(sw * z); const dh = Math.round(sh * z);
      if (dx > this.canvas.width || dy > this.canvas.height || dx + dw < 0 || dy + dh < 0) return;
      if (flip) { ctx.save(); ctx.translate(dx + dw, dy); ctx.scale(-1, 1); ctx.drawImage(img, sx, sy, sw, sh, 0, 0, dw, dh); ctx.restore(); } else ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
    };
    const g = this.sprites.ground;
    blit(g.canvas, 0, 0, g.w, g.h, 0, 0);
    const anim = (fps) => (view.reduced ? 0 : Math.floor((now / 1000) * fps));

    // Rings on the ground under what is selected or highlighted.
    this.groundMarks(view, now);

    // Everything with a footprint, depth sorted.
    const items = [...this.statics];
    const drops = [];
    for (const a of this.sim.actors.values()) {
      const cx = a.x + 0.5; const cy = a.y + 0.5;
      items.push({ kind: 'actor', a, box: [cx - 0.3, cx + 0.3, cy - 0.3, cy + 0.3], layer: 1 });
      if (a.role === 'driver' && a.intent?.carry) {
        const d = this.sim.dropOf(a);
        if (d) drops.push({ ...d, tone: a.intent.carry, task: a.task });
      }
    }
    // Packages put down: on a desk, a belt, the boss's desk, the drafting table or the outbox (stacked).
    const stacks = {};
    for (const d of drops) {
      const k = `${d.x},${d.y}`;
      const n = (stacks[k] = (stacks[k] ?? 0) + 1) - 1;
      items.push({ kind: 'package', d, n, box: [d.x + 0.2, d.x + 0.8, d.y + 0.2, d.y + 0.8], layer: 2 });
    }
    const delivered = Math.min(view.status?.ship?.delivered ?? 0, 6);
    for (let n = 0; n < delivered; n++) items.push({ kind: 'package', d: { x: 13, y: 22, on: 'delivered', tone: 'approved' }, n, box: [13.2, 13.8, 22.2, 22.8], layer: 2 });

    for (const it of items) this.measure(it, now, view);
    const order = depthSort(items.filter((it) => it.rect));
    this.drawn = [];
    for (const it of order) {
      this.drawItem(it, blit, anim, view, now);
      this.drawn.push(it);
    }
    this.overlays(view, now);
  }

  // Where an item's sprite lands, in scene pixels, for sorting, drawing and hit tests.
  measure(it, now, view) {
    const busy = view.status ?? {};
    if (it.kind === 'building') {
      const b = BUILDINGS[it.id];
      const lit = (busy[it.id]?.active ?? 0) > 0 || (it.id === 'hq' && (busy.hq?.planning || busy.hq?.alert));
      const s = this.sprites.buildings[it.id][lit ? 'lit' : 'dark'];
      const o = this.project(b.x0 * TILE, b.y0 * TILE);
      it.sprite = s; it.at = { x: o.x - s.ax, y: o.y - s.ay };
    } else if (it.kind === 'prop') {
      const p = it.p;
      const station = p.station?.split(':')[0]?.split('.')[0];
      const active = station ? this.stationActive(p, busy) : false;
      const frames = { machine: 3, belt: 2, flag: 3, dog: 2, desk: 2 }[p.kind] ?? 1;
      const fps = { machine: 4, belt: 6, flag: 3, dog: 1, desk: 3 }[p.kind] ?? 0;
      const frame = frames > 1 && (p.kind === 'flag' || p.kind === 'dog' || active) && !view.reduced ? Math.floor((now / 1000) * fps) % frames : 0;
      const s = this.sprites.prop(p, frame, active);
      const o = this.project(p.x * TILE, p.y * TILE);
      it.sprite = s; it.at = { x: o.x - s.ax, y: o.y - s.ay };
    } else if (it.kind === 'fountain') {
      const s = this.sprites.fountain[view.reduced ? 0 : Math.floor(now / 260) % 3];
      const o = this.project(11 * TILE, 11 * TILE);
      it.sprite = s; it.at = { x: o.x - s.ax, y: o.y - s.ay };
    } else if (it.kind === 'package') {
      const s = this.sprites.packages[it.d.tone] ?? this.sprites.packages.plain;
      const lift = { desk: 9, belt: 5, bossdesk: 10, drafting: 14, outbox: 15, delivered: 3 }[it.d.on] ?? 0;
      const o = this.project((it.d.x + 0.5) * TILE - 5, (it.d.y + 0.5) * TILE - 5, lift + it.n * 8);
      const bounce = it.d.on === 'belt' && !view.reduced ? Math.floor(now / 200) % 2 : 0;
      it.sprite = s; it.at = { x: o.x - s.ax, y: o.y - s.ay - bounce };
    } else if (it.kind === 'actor') {
      const a = it.a;
      const pose = this.sim.animOf(a, now);
      const view2 = pose.facing === 'ne' || pose.facing === 'nw' ? 'back' : 'front';
      const fps = ANIMS[pose.anim]?.fps ?? 2;
      const index = view.reduced ? 0 : Math.floor((now / 1000) * fps + (a.seed % 7));
      const f = this.sprites.character(`${a.role}:${a.seed}`, a.role, a.seed, pose.anim, index, view2, pose.sit);
      const feet = this.tileCenter(a.x, a.y);
      it.pose = pose; it.frame = f; it.flip = pose.facing === 'sw' || pose.facing === 'nw';
      it.at = { x: feet.x - FOOT_X, y: feet.y - FOOT_Y + (pose.sit ? -1 : 0) };
      it.feet = feet;
      it.rect = { l: it.at.x, t: it.at.y - 12, r: it.at.x + CHAR_W, b: it.at.y + CHAR_H };
      return;
    }
    const s = it.sprite;
    it.rect = { l: it.at.x, t: it.at.y, r: it.at.x + s.w, b: it.at.y + s.h };
  }

  stationActive(p, busy) {
    const [kind, i] = p.station.split(':');
    const area = STATION_AREA[kind.split('.')[0]];
    if (!area || !(busy[area]?.active > 0)) return false;
    // A station is busy when the character holding its spot is working there.
    for (const a of this.sim.actors.values()) {
      if (a.slot?.key === kind && String(a.slot.index) === i && !a.walking) {
        if (area === 'checks') return a.intent?.activity === 'operate';
        return a.intent?.activity === 'type' || a.intent?.activity === 'review';
      }
    }
    return false;
  }

  drawItem(it, blit, anim, view) {
    if (it.kind === 'actor') {
      const { a, frame: f, pose } = it;
      const carrying = pose.anim === 'carry' || pose.anim === 'hold';
      const pkg = carrying ? this.sprites.packages[a.intent?.carry] ?? this.sprites.packages.plain : null;
      const back = f.view === 'back';
      const pkgAt = pkg && { x: it.feet.x - pkg.ax + (it.flip ? -2 : 2), y: it.feet.y - 13 - pkg.ay + (back ? -2 : 0) };
      const faded = a.leaving || view.dimTask && a.task !== view.dimTask && a.role !== 'boss';
      if (faded) this.ctx.globalAlpha = 0.45;
      if (pkg && back) blit(pkg.canvas, 0, 0, pkg.w, pkg.h, pkgAt.x, pkgAt.y);
      blit(f.canvas, f.sx, f.sy, f.w, f.h, it.at.x, it.at.y, it.flip);
      if (pkg && !back) blit(pkg.canvas, 0, 0, pkg.w, pkg.h, pkgAt.x, pkgAt.y);
      this.ctx.globalAlpha = 1;
      return;
    }
    const s = it.sprite;
    if (it.kind === 'package' && view.dimTask && it.d.task !== view.dimTask) this.ctx.globalAlpha = 0.45;
    blit(s.canvas, 0, 0, s.w, s.h, it.at.x, it.at.y);
    this.ctx.globalAlpha = 1;
  }

  // Ellipses under the selected or highlighted characters, and a diamond around a selected place.
  groundMarks(view, now) {
    const { ctx } = this;
    const z = this.cam.zoom;
    const pulse = view.reduced ? 1 : 0.75 + 0.25 * Math.sin(now / 250);
    const ring = (a, color) => {
      const p = this.toScreen(this.tileCenter(a.x, a.y).x, this.tileCenter(a.x, a.y).y);
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, 11 * z, 5.5 * z, 0, 0, Math.PI * 2);
      ctx.strokeStyle = color; ctx.lineWidth = Math.max(2, z * 1.2); ctx.globalAlpha = pulse; ctx.stroke(); ctx.globalAlpha = 1;
    };
    for (const a of this.sim.actors.values()) {
      if (view.selected?.type === 'actor' && view.selected.id === a.id) ring(a, '#ffd85a');
      else if (view.highlightTask && a.task === view.highlightTask) ring(a, '#7fd0ff');
    }
    if (view.selected?.type === 'place') {
      const [x0, x1, y0, y1] = AREAS[view.selected.id];
      const pts = [[x0, y0], [x1 + 1, y0], [x1 + 1, y1 + 1], [x0, y1 + 1]].map(([x, y]) => { const s = this.project(x * TILE, y * TILE); return this.toScreen(s.x, s.y); });
      ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.closePath();
      ctx.fillStyle = 'rgba(255,216,90,0.12)'; ctx.fill();
      ctx.setLineDash([6 * this.dpr, 4 * this.dpr]); ctx.strokeStyle = '#ffd85a'; ctx.lineWidth = 2 * this.dpr; ctx.globalAlpha = pulse; ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1;
    }
  }

  // ---- Overlays: drawn in screen pixels, so text stays sharp at every zoom ----------------------------------------
  overlays(view, now) {
    const { ctx } = this;
    const z = this.cam.zoom; const d = this.dpr;
    const font = (px, weight = 600) => `${weight} ${Math.round(px * d)}px ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif`;
    // Building badges: how many tasks are at each stage, and the HQ alert.
    for (const [id, b] of Object.entries(BUILDINGS)) {
      const s = view.status?.[id] ?? {};
      const c = this.project(((b.x0 + b.x1) / 2) * TILE, ((b.y0 + b.y1) / 2) * TILE, b.h + 18);
      const top = this.toScreen(c.x, c.y);
      if (id === 'hq' && s.alert) {
        const t = view.reduced ? 1 : 0.6 + 0.4 * Math.abs(Math.sin(now / 300));
        const r = 11 * d;
        ctx.globalAlpha = t;
        ctx.beginPath(); ctx.arc(top.x, top.y - 26 * d, r, 0, Math.PI * 2);
        ctx.fillStyle = s.alert === 'user' ? '#e2574c' : '#f2b544'; ctx.fill();
        ctx.lineWidth = 2 * d; ctx.strokeStyle = '#2b2235'; ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.fillStyle = '#fff'; ctx.font = font(15, 800); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('!', top.x, top.y - 25.5 * d);
      }
      const count = id === 'ship' ? s.active + (s.outbox ?? 0) : s.active;
      if (count > 0 && id !== 'cafe') badge(ctx, top.x + 30 * d, top.y - 18 * d, String(count), id === 'checks' ? '#2f9a4c' : id === 'ops' ? '#3f6f9a' : '#4f7fe0', d, font);
    }
    // Chimney smoke while checks run.
    if ((view.status?.checks?.active ?? 0) > 0 && !view.reduced) {
      const base = this.project(23 * TILE - 25, 9 * TILE + 11, 36 + 30);
      for (let i = 0; i < 4; i++) {
        const t = ((now / 1600) + i / 4) % 1;
        const p = this.toScreen(base.x + Math.sin(t * 6 + i) * 3, base.y - t * 26);
        ctx.globalAlpha = 0.55 * (1 - t);
        ctx.beginPath(); ctx.arc(p.x, p.y, (2 + t * 5) * z, 0, Math.PI * 2); ctx.fillStyle = '#e8e4ef'; ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
    // Per-character: task tags, icons, labels; bubbles last.
    const bubbles = [];
    const sel = view.selected?.type === 'actor' ? view.selected.id : null;
    for (const it of this.drawn) {
      if (it.kind !== 'actor') continue;
      const a = it.a;
      if (a.leaving) continue;
      const head = this.toScreen(it.feet.x, it.at.y + (it.pose.sit ? 4 : 0) + 1);
      const feet = this.toScreen(it.feet.x, it.feet.y);
      // Stamp marks: a ✓ or ✗ flashing over the desk while the reviewer stamps.
      if (it.pose.ink) {
        ctx.font = font(16, 900); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillStyle = it.pose.ink === 'green' ? '#4cc26a' : '#e2574c';
        ctx.strokeStyle = '#2b2235'; ctx.lineWidth = 3 * d;
        const p = { x: feet.x + 10 * z * (it.flip ? -1 : 1), y: feet.y - 4 * z };
        ctx.strokeText(it.pose.ink === 'green' ? '✓' : '✗', p.x, p.y); ctx.fillText(it.pose.ink === 'green' ? '✓' : '✗', p.x, p.y);
      }
      if (view.taskTags && a.role === 'driver' && z >= 1) chip(ctx, feet.x, feet.y + 5 * z, view.tagOf(a.task), view.highlightTask === a.task || sel === a.id ? '#ffd85a' : '#f7f3e8', d, font);
      const hovered = view.hover?.type === 'actor' && view.hover.id === a.id;
      if (sel === a.id || hovered || view.labels) label(ctx, head.x, head.y - 4 * d, a.name, d, font, sel === a.id);
      if (a.moment?.text && now < a.moment.until) bubbles.push({ a, x: head.x, y: head.y - (sel === a.id || hovered || view.labels ? 22 * d : 4 * d), text: a.moment.text, pri: (sel === a.id ? 2 : 0) + (a.task && a.task === view.highlightTask ? 1 : 0), at: a.moment.until });
      else if (a.intent?.icon && !a.walking) icon(ctx, this.sprites.icons[a.intent.icon], head.x + 9 * z, head.y + 2 * z, z, d);
    }
    // At most a few bubbles, the selected and newest first, nudged apart when they overlap.
    bubbles.sort((p, q) => q.pri - p.pri || q.at - p.at);
    const placed = [];
    for (const b of bubbles.slice(0, MAX_BUBBLES)) placed.push(bubble(ctx, b, placed, d, font));
  }

  // What is under a canvas point: a character, a building, or a place by its ground.
  hit(px, py) {
    const s = this.toScene(px, py);
    for (let i = this.drawn.length - 1; i >= 0; i--) {
      const it = this.drawn[i];
      if (!it.rect || s.x < it.rect.l || s.x >= it.rect.r || s.y < it.rect.t || s.y >= it.rect.b) continue;
      if (it.kind === 'actor') {
        const lx = Math.floor(s.x - it.at.x); const ly = Math.floor(s.y - it.at.y);
        const fx = it.flip ? CHAR_W - 1 - lx : lx;
        // Characters are small: anything within their frame (and a little above the head) counts.
        if (ly < 0 || it.frame.pix.alpha(fx, ly) || it.frame.pix.alpha(fx + 1, ly) || it.frame.pix.alpha(fx - 1, ly) || ly < 8) return { type: 'actor', id: it.a.id };
        continue;
      }
      if (it.kind === 'building') {
        const a = it.sprite.pix.alpha(Math.floor(s.x - it.at.x), Math.floor(s.y - it.at.y));
        if (a) return { type: 'place', id: it.id };
      }
    }
    const X = ((s.x - this.origin.x) + 2 * (s.y - this.origin.y)) / 2;
    const Y = (2 * (s.y - this.origin.y) - (s.x - this.origin.x)) / 2;
    const area = areaAt(Math.floor(X / TILE), Math.floor(Y / TILE));
    return area ? { type: 'place', id: area } : null;
  }

  sceneOfPlace(id) {
    const [x0, x1, y0, y1] = AREAS[id];
    return this.project(((x0 + x1 + 1) / 2) * TILE, ((y0 + y1 + 1) / 2) * TILE, 20);
  }
}

// ---- Overlay pieces ------------------------------------------------------------------------------------------------
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function badge(ctx, x, y, text, color, d, font) {
  ctx.font = font(11, 800);
  const w = Math.max(18 * d, ctx.measureText(text).width + 10 * d);
  roundRect(ctx, x - w / 2, y - 9 * d, w, 18 * d, 9 * d);
  ctx.fillStyle = color; ctx.fill(); ctx.lineWidth = 2 * d; ctx.strokeStyle = '#2b2235'; ctx.stroke();
  ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(text, x, y + 0.5 * d);
}
function chip(ctx, x, y, text, color, d, font) {
  if (!text) return;
  ctx.font = font(10, 700);
  const w = ctx.measureText(text).width + 8 * d;
  roundRect(ctx, x - w / 2, y, w, 14 * d, 4 * d);
  ctx.fillStyle = color; ctx.fill(); ctx.lineWidth = 1.5 * d; ctx.strokeStyle = '#2b2235'; ctx.stroke();
  ctx.fillStyle = '#2b2235'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(text, x, y + 7.5 * d);
}
function label(ctx, x, y, text, d, font, strong) {
  ctx.font = font(11, 700);
  const w = ctx.measureText(text).width + 10 * d;
  roundRect(ctx, x - w / 2, y - 16 * d, w, 16 * d, 8 * d);
  ctx.fillStyle = strong ? '#ffd85a' : 'rgba(30,34,52,0.88)'; ctx.fill();
  ctx.fillStyle = strong ? '#2b2235' : '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(text, x, y - 7.5 * d);
}
function icon(ctx, img, x, y, z, d) {
  if (!img) return;
  const s = Math.max(2, Math.round(Math.min(z, 3 * d)));
  const w = 9 * s + 6 * d; const h = 9 * s + 6 * d;
  roundRect(ctx, x - w / 2, y - h, w, h, 5 * d);
  ctx.fillStyle = '#ffffff'; ctx.fill(); ctx.lineWidth = 1.5 * d; ctx.strokeStyle = '#2b2235'; ctx.stroke();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, Math.round(x - (9 * s) / 2), Math.round(y - h + 3 * d), 9 * s, 9 * s);
}
function bubble(ctx, b, placed, d, font) {
  ctx.font = font(12, 700);
  const w = Math.min(220 * d, ctx.measureText(b.text).width + 16 * d);
  const h = 24 * d;
  let x = b.x - w / 2; let y = b.y - h - 8 * d;
  for (let tries = 0; tries < 6; tries++) {
    const hit = placed.find((p) => x < p.x + p.w && x + w > p.x && y < p.y + p.h && y + h > p.y);
    if (!hit) break;
    y = hit.y - h - 4 * d;
  }
  roundRect(ctx, x, y, w, h, 10 * d);
  ctx.fillStyle = '#ffffff'; ctx.fill(); ctx.lineWidth = 2 * d; ctx.strokeStyle = '#2b2235'; ctx.stroke();
  ctx.beginPath(); ctx.moveTo(b.x - 5 * d, y + h - 1); ctx.lineTo(b.x, Math.min(b.y - 2 * d, y + h + 7 * d)); ctx.lineTo(b.x + 5 * d, y + h - 1); ctx.closePath();
  ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#ffffff'; ctx.fillRect(b.x - 4 * d, y + h - 3 * d, 8 * d, 3 * d);
  ctx.fillStyle = '#2b2235'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.save(); roundRect(ctx, x, y, w, h, 10 * d); ctx.clip();
  ctx.fillText(b.text, x + w / 2, y + h / 2 + 0.5 * d);
  ctx.restore();
  return { x, y, w, h };
}

// ---- Depth sorting ---------------------------------------------------------------------------------------------------
// Isometric boxes can't be ordered by one key: a character beside a long building is in front of it even though its
// x + y is smaller. So only items whose sprites overlap on screen are compared, by their ground footprints, and the
// resulting graph is ordered topologically (ties and the rare cycle fall back to depth).
export function before(a, b) {
  const [ax0, ax1, ay0, ay1] = a.box; const [bx0, bx1, by0, by1] = b.box;
  const aBehind = ax1 <= bx0 + 1e-6 || ay1 <= by0 + 1e-6;
  const bBehind = bx1 <= ax0 + 1e-6 || by1 <= ay0 + 1e-6;
  if (aBehind !== bBehind) return aBehind;
  if (!aBehind && a.layer !== b.layer) return a.layer < b.layer;
  return depthKey(a) <= depthKey(b);
}
const depthKey = (it) => (it.box[0] + it.box[1] + it.box[2] + it.box[3]) / 2 + it.layer * 0.01;

export function depthSort(items) {
  const n = items.length;
  const after = Array.from({ length: n }, () => []);
  const indeg = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    const a = items[i].rect;
    for (let j = i + 1; j < n; j++) {
      const b = items[j].rect;
      if (a.r <= b.l || b.r <= a.l || a.b <= b.t || b.b <= a.t) continue;
      if (before(items[i], items[j])) { after[i].push(j); indeg[j]++; } else { after[j].push(i); indeg[i]++; }
    }
  }
  const keys = items.map(depthKey);
  const ready = [];
  for (let i = 0; i < n; i++) if (!indeg[i]) ready.push(i);
  const out = [];
  const done = new Uint8Array(n);
  while (out.length < n) {
    if (!ready.length) { // a cycle: release the nearest-to-the-back item
      let best = -1;
      for (let i = 0; i < n; i++) if (!done[i] && (best < 0 || keys[i] < keys[best])) best = i;
      indeg[best] = 0; ready.push(best);
    }
    let bi = 0;
    for (let k = 1; k < ready.length; k++) if (keys[ready[k]] < keys[ready[bi]]) bi = k;
    const i = ready.splice(bi, 1)[0];
    if (done[i]) continue;
    done[i] = 1;
    out.push(items[i]);
    for (const j of after[i]) if (--indeg[j] === 0 && !done[j]) ready.push(j);
  }
  return out;
}

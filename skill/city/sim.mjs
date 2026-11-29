// The presentation simulation: where every character is, where it is walking, which animation it plays.
// It reconciles toward the newest intents (behavior.mjs) and never feeds anything back to the crew: if an agent has
// already moved on, its character simply re-routes from wherever it is. Time is passed in, so runs are deterministic.
import { OVERFLOW, PROPS, SPAWN, SPOTS, dirOf, findPath, nearestWalkable, walkable } from './world.mjs';

export const WALK_SPEED = 2.6; // tiles per second
export const RUN_SPEED = 4.6;
export const BUBBLE_MS = 3800;
export const MOMENT_MS = 1900;
export const VISIT_MS = 2600;
const RUN_DISTANCE = 14; // longer walks are run
const EXITS = [[23, 7], [0, 8], [16, 23], [7, 0], [23, 15], [0, 16], [8, 23], [15, 0]];
// Expressive animations are played facing the viewer; sitting and walking keep their facing.
const BACK_TO_FRONT = { ne: 'se', nw: 'sw', se: 'se', sw: 'sw' };
// Small idle variations per activity: cosmetic, never a statement about the work.
const IDLES = {
  type: ['stretch'], review: ['glasses'], read: ['glasses'], wait: ['watch', 'tap'], hold: ['watch'], rest: ['drink', 'read', 'drink'],
  idle: ['look', 'stretch'], operate: ['watch'], plan: ['glasses'],
};
const IDLE_MS = { stretch: 1600, glasses: 1200, watch: 1500, tap: 1400, drink: 2200, read: 3000, look: 1400 };

export function hash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
export function prng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const key = (x, y) => `${x},${y}`;

export class Sim {
  constructor({ reducedMotion = false } = {}) {
    this.actors = new Map();
    this.taken = new Map(); // tile → actor id holding it as its spot
    this.reducedMotion = reducedMotion;
  }

  // ---- Spots -------------------------------------------------------------------------------------------------------
  release(a, which = 'slot') {
    const s = a[which];
    if (s && this.taken.get(key(s.x, s.y)) === a.id) this.taken.delete(key(s.x, s.y));
    a[which] = null;
  }

  isFree(x, y, id) {
    const holder = this.taken.get(key(x, y));
    return !holder || holder === id;
  }

  // The first free spot of a kind, else the area's overflow tiles, else the nearest free walkable tile.
  claim(a, spotKey, which = 'slot') {
    const cur = a[which];
    if (cur && cur.key === spotKey) return cur;
    this.release(a, which);
    const list = SPOTS[spotKey] ?? [];
    let slot = null;
    list.some(([x, y, facing, pose], index) => this.isFree(x, y, a.id) && (slot = { x, y, facing, pose, index, key: spotKey }));
    if (!slot) {
      const area = spotKey.split('.')[0];
      const facing = list[0]?.[2] ?? 'sw';
      const tile = (OVERFLOW[area] ?? []).find(([x, y]) => this.isFree(x, y, a.id)) ?? this.nearestFree(list[0] ?? OVERFLOW[area]?.[0] ?? [12, 8], a.id);
      slot = { x: tile[0], y: tile[1], facing, pose: 'stand', index: -1, key: spotKey };
    }
    this.taken.set(key(slot.x, slot.y), a.id);
    a[which] = slot;
    return slot;
  }

  nearestFree([x0, y0], id) {
    const seen = new Set([key(x0, y0)]);
    const queue = [[x0, y0]];
    while (queue.length) {
      const [x, y] = queue.shift();
      if (walkable(x, y) && this.isFree(x, y, id)) return [x, y];
      for (const [dx, dy] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
        const nx = x + dx; const ny = y + dy;
        if (nx < 0 || ny < 0 || nx > 23 || ny > 23 || seen.has(key(nx, ny))) continue;
        seen.add(key(nx, ny));
        queue.push([nx, ny]);
      }
    }
    return [x0, y0];
  }

  // ---- Movement ----------------------------------------------------------------------------------------------------
  place(a, x, y, facing) {
    Object.assign(a, { x, y, path: [], walking: false, dir: facing ?? a.dir });
  }

  goTo(a, slot, { instant = false, urgent = false } = {}) {
    if (!slot) return;
    if (instant || this.reducedMotion) return this.place(a, slot.x, slot.y, slot.facing);
    // Keep heading for the tile already being walked to, so an interrupted walk turns smoothly instead of jumping.
    const from = a.path.length ? a.path[0] : [Math.round(a.x), Math.round(a.y)];
    const start = walkable(...from) || from[0] === slot.x && from[1] === slot.y ? from : nearestWalkable(from);
    const path = findPath(start, [slot.x, slot.y]);
    if (!path) return this.place(a, slot.x, slot.y, slot.facing);
    if (path[0][0] === a.x && path[0][1] === a.y) path.shift(); // already standing on the first tile
    a.path = path;
    a.running = urgent || path.length > RUN_DISTANCE;
    a.walking = path.length > 0;
  }

  // ---- Reconciling with the newest intents -------------------------------------------------------------------------
  // `instant` places everyone directly (first load, a reconnect after a long gap, reduced motion).
  sync(castList, intentMap, { instant = false, now = 0 } = {}) {
    const wanted = new Set(castList.map((c) => c.id));
    for (const c of castList) {
      let a = this.actors.get(c.id);
      const intent = intentMap[c.id] ?? { spot: 'plaza.bench', activity: 'idle' };
      if (!a) {
        const seed = hash(c.id);
        const spawn = instant ? null : SPAWN[c.role] ?? SPAWN.default;
        a = { ...c, seed, rnd: prng(seed), x: 0, y: 0, dir: 'sw', path: [], walking: false, running: false, slot: null, visit: null, errand: null,
          moment: null, idle: null, nextIdle: now + 4000 + (seed % 6000), leaving: false, intent };
        this.actors.set(c.id, a);
        if (spawn) this.place(a, spawn[0], spawn[1], 'sw');
      }
      Object.assign(a, { name: c.name, leaving: false });
      const moved = !a.slot || a.slot.key !== intent.spot;
      a.intent = intent;
      const slot = this.claim(a, intent.spot);
      if (a.visit && !instant) continue; // on a short errand; it returns to its spot afterwards
      if (a.visit) { this.release(a, 'errand'); a.visit = null; }
      if (instant || moved || (!a.path.length && (a.x !== slot.x || a.y !== slot.y))) this.goTo(a, slot, { instant, urgent: intent.urgent });
    }
    for (const a of this.actors.values()) {
      if (wanted.has(a.id) || a.leaving) continue;
      // Gone from the cast (its task finished long ago, the run changed): walk out of town, then disappear.
      this.release(a);
      this.release(a, 'errand');
      a.visit = null;
      if (instant || this.reducedMotion) { this.actors.delete(a.id); continue; }
      a.leaving = true;
      const here = [Math.round(a.x), Math.round(a.y)];
      const exit = EXITS.reduce((best, e) => (Math.abs(e[0] - here[0]) + Math.abs(e[1] - here[1]) < Math.abs(best[0] - here[0]) + Math.abs(best[1] - here[1]) ? e : best));
      this.goTo(a, { x: exit[0], y: exit[1], facing: 'sw' });
    }
  }

  // Moments: the newest replaces the older one, so nothing piles up during a burst of events.
  react(list, now) {
    for (const m of list) {
      const a = this.actors.get(m.actor);
      if (!a || a.leaving) continue;
      a.moment = { text: m.text, anim: m.anim, until: now + BUBBLE_MS, animUntil: now + MOMENT_MS };
      a.idle = null;
      if (m.visit && !this.reducedMotion && SPOTS[m.visit]) {
        const slot = this.claim(a, m.visit, 'errand');
        a.visit = { phase: 'going', leaveAt: 0 };
        this.goTo(a, slot, { urgent: false });
      }
    }
  }

  // ---- Time ----------------------------------------------------------------------------------------------------------
  step(dt, now) {
    for (const a of [...this.actors.values()]) {
      if (a.path.length) {
        let budget = (a.running ? RUN_SPEED : WALK_SPEED) * dt;
        while (budget > 0 && a.path.length) {
          const [tx, ty] = a.path[0];
          const dx = tx - a.x; const dy = ty - a.y;
          const d = Math.hypot(dx, dy);
          if (d > 1e-6) a.dir = dirOf(dx, dy);
          if (d <= budget) { a.x = tx; a.y = ty; budget -= d; a.path.shift(); } else { a.x += (dx / d) * budget; a.y += (dy / d) * budget; budget = 0; }
        }
        a.walking = a.path.length > 0;
        if (!a.walking) this.arrived(a, now);
      }
      if (a.leaving && !a.walking) { this.actors.delete(a.id); continue; }
      if (a.visit?.phase === 'there' && now >= a.visit.leaveAt) {
        this.release(a, 'errand');
        a.visit = null;
        this.goTo(a, a.slot);
      }
      if (a.moment && now >= a.moment.until) a.moment = null;
      if (a.idle && now >= a.idle.until) a.idle = null;
      if (!a.walking && !a.moment && !a.idle && now >= a.nextIdle) {
        const options = IDLES[a.intent?.activity] ?? [];
        const pick = options.length && a.rnd() < 0.7 ? options[Math.floor(a.rnd() * options.length)] : null;
        if (pick && !this.reducedMotion) a.idle = { anim: pick, until: now + IDLE_MS[pick] };
        a.nextIdle = now + 6000 + a.rnd() * 9000;
      }
    }
  }

  arrived(a, now) {
    if (a.visit?.phase === 'going') {
      a.visit.phase = 'there';
      a.visit.leaveAt = now + VISIT_MS;
      a.dir = a.errand?.facing ?? a.dir;
      return;
    }
    if (a.slot && a.x === a.slot.x && a.y === a.slot.y) a.dir = a.slot.facing;
  }

  // Whether anything moves: the renderer draws at full rate only then.
  get busy() {
    for (const a of this.actors.values()) if (a.walking) return true;
    return false;
  }

  // ---- What to draw ----------------------------------------------------------------------------------------------------
  // The animation for an actor now: { anim, facing, sit }.
  animOf(a, now) {
    const carrying = a.role === 'driver' && a.intent?.carry && !this.dropOf(a);
    if (a.walking) return { anim: carrying ? 'carry' : a.running ? 'run' : 'walk', facing: a.dir, sit: false };
    const here = a.visit ? null : a.slot;
    const seated = here?.pose === 'sit' && a.x === here.x && a.y === here.y;
    const front = BACK_TO_FRONT[a.dir];
    if (a.moment && now < a.moment.animUntil) {
      const m = a.moment.anim;
      if (m === 'talk') return { anim: 'talk', facing: seated ? a.dir : front, sit: seated };
      if (m === 'stamp' || m === 'reject') return { anim: 'stamp', facing: seated ? a.dir : front, sit: seated, ink: m === 'stamp' ? 'green' : 'red' };
      return { anim: m, facing: front, sit: false };
    }
    if (a.idle) return { anim: a.idle.anim, facing: seated ? a.dir : front, sit: seated };
    switch (a.intent?.activity) {
      case 'type': return { anim: seated ? 'type' : 'operate', facing: a.dir, sit: seated };
      case 'review': case 'read': case 'plan': return { anim: 'read', facing: seated ? a.dir : front, sit: seated };
      case 'operate': return { anim: 'operate', facing: a.dir, sit: false };
      case 'repair': return { anim: 'repair', facing: a.dir, sit: false };
      case 'sleep': return { anim: 'sleep', facing: seated ? a.dir : front, sit: seated };
      case 'frustrated': return { anim: 'worry', facing: front, sit: false };
      case 'celebrate': return { anim: 'cheer', facing: front, sit: false };
      default: return { anim: carrying ? 'hold' : seated ? 'sit' : 'idle', facing: a.dir, sit: seated };
    }
  }

  // Where a waiting driver has put its package down, if anywhere: { x, y, on }.
  dropOf(a) {
    const drop = a.intent?.drop;
    if (!drop || a.walking || a.visit) return null;
    if (drop === 'coder' || drop === 'reviewer') {
      const o = this.actors.get(`${drop}:${a.task}`);
      const s = o?.slot;
      if (!s || s.index < 0 || o.walking || o.x !== s.x || o.y !== s.y || !s.key.endsWith('.seat')) return null;
      return { x: s.x, y: s.y + 1, on: 'desk' };
    }
    if (drop === 'lane') {
      const s = a.slot;
      if (!s || s.key !== 'checks.operator' || s.index < 0) return null;
      return { x: s.x, y: s.y - 1, on: 'belt' };
    }
    const p = PROPS.find((q) => q.kind === { boss: 'bossdesk', drafting: 'drafting', outbox: 'outbox' }[drop]);
    return p ? { x: p.x, y: p.y, on: p.kind } : null;
  }
}

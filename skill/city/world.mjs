// The city's fixed geography: a 24×24 tile grid, the functional areas on it, the spots where characters stand or sit,
// and A* over the walkable tiles. Pure data and math: no DOM, so tests and the renderer share it.
//
// Tile coordinates: x grows toward the lower right of the screen, y toward the lower left (2:1 isometric).
// Roads run along x = 7–8 and 15–16 and y = 7–8 and 15–16, cutting the town into nine blocks.

export const SIZE = 24;
export const TILE = 16; // world pixels per tile edge; the renderer projects (X, Y, Z) world pixels to the screen

// Directions match the four isometric sprite facings.
export const DIRS = { se: [1, 0], sw: [0, 1], nw: [-1, 0], ne: [0, -1] };
export const dirOf = (dx, dy) => (Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 'se' : 'nw') : (dy >= 0 ? 'sw' : 'ne'));

export const isoX = (X, Y) => X - Y;
export const isoY = (X, Y, Z = 0) => Math.floor((X + Y) / 2) - Z;

// ---- Ground ----------------------------------------------------------------------------------------------------
// Each tile has a ground type. Characters walk on every type except grass, water and building.
const ROAD_LINES = [7, 8, 15, 16];
export const WALKABLE = new Set(['road', 'paving', 'patio', 'plaza', 'wood', 'parkpath']);

// Buildings: footprint [x0, x1) × [y0, y1), wall height in world pixels. `door` is the tile outside the door.
export const BUILDINGS = {
  ops: { name: 'Coordination Office', short: 'OPS', x0: 1, x1: 5, y0: 1, y1: 4, h: 34, door: [3, 4], stage: 'Scheduling, driver launches, recovery and triage', role: 'orchestrator' },
  hq: { name: 'The Crew HQ', short: 'HQ', x0: 0, x1: 4, y0: 9, y1: 14, h: 50, door: [4, 11], stage: 'Planning, contracts, replans, merge decisions, escalations', role: 'boss' },
  code: { name: 'Coding Studio', short: 'CODE', x0: 9, x1: 15, y0: 0, y1: 3, h: 40, door: [11, 3], stage: 'Implementation: the coder writes and fixes the change', role: 'coder' },
  review: { name: 'Review Office', short: 'REVIEW', x0: 17, x1: 23, y0: 0, y1: 3, h: 40, door: [19, 3], stage: 'Independent review against the contract', role: 'reviewer' },
  checks: { name: 'Checks Factory', short: 'CHECKS', x0: 17, x1: 24, y0: 9, y1: 12, h: 36, door: [23, 12], stage: 'Deterministic checks and gates, run by the driver in a sandbox', role: 'driver' },
  ship: { name: 'Git & Delivery', short: 'SHIP', x0: 9, x1: 13, y0: 17, y1: 23, h: 38, door: [13, 20], stage: 'Syncing with the base branch, PRs and CI, merges', role: 'driver' },
  cafe: { name: 'Café', short: 'CAFE', x0: 0, x1: 3, y0: 17, y1: 22, h: 30, door: [3, 19], stage: 'Agents with nothing to do right now', role: null },
};

// The block each place occupies, for selecting a place by clicking its ground. Park and plaza are places too.
export const AREAS = {
  ops: [0, 6, 0, 6], hq: [0, 6, 9, 14], code: [9, 14, 0, 6], review: [17, 23, 0, 6], checks: [17, 23, 9, 14],
  ship: [9, 14, 17, 23], cafe: [0, 6, 17, 23], park: [17, 23, 17, 23], plaza: [9, 14, 9, 14],
};
export const PLACES = {
  ...Object.fromEntries(Object.entries(BUILDINGS).map(([id, b]) => [id, { name: b.name, stage: b.stage }])),
  park: { name: 'Park', stage: 'Agents whose tasks are finished' },
  plaza: { name: 'Fountain Plaza', stage: 'Tasks waiting for their dependencies to be merged' },
};
export const areaAt = (x, y) => Object.entries(AREAS).find(([, [x0, x1, y0, y1]]) => x >= x0 && x <= x1 && y >= y0 && y <= y1)?.[0] ?? null;

function buildGround() {
  const g = Array.from({ length: SIZE }, () => Array(SIZE).fill('grass'));
  const set = (x0, x1, y0, y1, type) => { for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) g[y][x] = type; };
  for (const l of ROAD_LINES) { set(0, SIZE - 1, l, l, 'road'); set(l, l, 0, SIZE - 1, 'road'); }
  // Forecourts and patios in front of each building's visible faces.
  set(0, 6, 4, 6, 'paving'); set(5, 6, 0, 3, 'paving'); // ops
  set(4, 6, 9, 14, 'paving'); // hq porch
  set(9, 14, 3, 6, 'wood'); // code patio
  set(17, 23, 3, 6, 'wood'); // review patio
  set(17, 23, 12, 14, 'paving'); // checks yard
  set(13, 14, 17, 23, 'paving'); // ship forecourt
  set(3, 6, 17, 23, 'patio'); // café terrace
  set(9, 14, 9, 14, 'plaza');
  // The park: grass crossed by two paths.
  set(17, 23, 20, 20, 'parkpath'); set(20, 20, 17, 23, 'parkpath');
  for (const b of Object.values(BUILDINGS)) set(b.x0, b.x1 - 1, b.y0, b.y1 - 1, 'building');
  set(11, 12, 11, 12, 'water');
  return g;
}
export const GROUND = buildGround();

// ---- Props: decoration and furniture. `block` props make their tile unwalkable. ---------------------------------
export const PROPS = [];
const prop = (kind, x, y, extra = {}) => PROPS.push({ kind, x, y, block: true, ...extra });

// Workstations: a desk per seat, the seat behind it (characters face the viewer, SW). The first column of each patio
// stays free as an aisle, so every seat can be reached.
const CODE_DESKS = [10, 11, 12, 13, 14].map((x) => ({ seat: [x, 4], desk: [x, 5] }));
const REVIEW_DESKS = [18, 19, 20, 21, 22].map((x) => ({ seat: [x, 4], desk: [x, 5] }));
CODE_DESKS.forEach((d, i) => prop('desk', ...d.desk, { variant: 'laptop', station: `code.seat:${i}` }));
REVIEW_DESKS.forEach((d, i) => prop('desk', ...d.desk, { variant: 'papers', station: `review.seat:${i}` }));
// Checks: a test machine per lane against the factory, a belt in front of it, the driver operating from the yard.
const LANES = [17, 18, 19, 20, 21, 22];
LANES.forEach((x, i) => { prop('machine', x, 12, { station: `checks.operator:${i}` }); prop('belt', x, 13, { station: `checks.operator:${i}` }); });
prop('belt', 23, 13, { end: true });
// HQ: the boss's desk and the drafting table used for replans; the flag.
prop('bossdesk', 5, 11);
prop('drafting', 5, 13);
prop('flag', 6, 9);
// Ship: the outbox (packages awaiting authorization), the delivered stack and the delivery van.
prop('outbox', 13, 18);
prop('delivered', 13, 22);
prop('van', 14, 23);
// Café terrace: two tables with umbrellas and a menu board.
prop('table', 4, 18, { umbrella: 'red' });
prop('table', 4, 21, { umbrella: 'teal' });
prop('menu', 6, 17);
// Plaza: lamps on the corners; benches are seats (drawn under whoever sits there), so they don't block.
for (const [x, y] of [[9, 9], [14, 9], [9, 14], [14, 14], [6, 6]]) prop('lamp', x, y);
for (const [x, y, dir] of [[10, 11, 'se'], [10, 12, 'se'], [11, 10, 'sw'], [12, 10, 'sw'], [13, 11, 'nw'], [13, 12, 'nw'], [11, 13, 'ne'], [12, 13, 'ne']]) prop('bench', x, y, { block: false, dir });
// The park: benches along the cross paths, trees, flowers, a lamp and a sleeping dog.
for (const [x, y, dir] of [[18, 19, 'sw'], [19, 19, 'sw'], [21, 19, 'sw'], [22, 19, 'sw'], [18, 21, 'ne'], [19, 21, 'ne'], [21, 21, 'ne'], [22, 21, 'ne']]) prop('bench', x, y, { block: false, dir });
prop('dog', 21, 22);
prop('lamp', 19, 18);
for (const [x, y] of [[18, 17], [22, 23], [18, 23], [22, 17]]) prop('flowers', x, y);
// Trees and bushes on the spare grass.
const TREES = [[0, 0], [0, 3], [23, 1], [0, 14], [2, 14], [0, 23], [1, 22], [9, 23], [11, 23], [17, 17], [23, 17], [17, 22], [23, 22], [23, 23]];
TREES.forEach(([x, y], i) => prop('tree', x, y, { variant: i % 3 }));
for (const [x, y] of [[2, 0], [4, 0], [23, 0], [3, 14], [2, 22], [12, 23], [10, 23], [17, 18]]) prop('bush', x, y);
for (const p of PROPS) if (['tree', 'bush', 'flowers', 'dog'].includes(p.kind) && GROUND[p.y][p.x] !== 'grass') throw new Error(`${p.kind} at ${p.x},${p.y} is not on grass`);

const blocked = new Set(PROPS.filter((p) => p.block).map((p) => `${p.x},${p.y}`));
export const walkable = (x, y) => x >= 0 && y >= 0 && x < SIZE && y < SIZE && WALKABLE.has(GROUND[y][x]) && !blocked.has(`${x},${y}`);

// ---- Spots: named places characters go to. Each spot is [x, y, facing, pose]; pose 'sit' or 'stand'. -----------
// Index-paired lists (a coder seat and its desk, a checks operator and their lane) share the index.
export const SPOTS = {
  'code.seat': CODE_DESKS.map((d) => [...d.seat, 'sw', 'sit']),
  'code.wait': [9, 10, 11, 12, 13, 14].map((x) => [x, 6, 'ne', 'stand']),
  'review.seat': REVIEW_DESKS.map((d) => [...d.seat, 'sw', 'sit']),
  'review.wait': [17, 18, 19, 20, 21, 22, 23].map((x) => [x, 6, 'ne', 'stand']),
  'checks.operator': LANES.map((x) => [x, 14, 'ne', 'stand']),
  'ops.orchestrator': [[2, 5, 'sw', 'stand'], [4, 5, 'sw', 'stand'], [1, 5, 'sw', 'stand'], [3, 5, 'se', 'stand']],
  'ops.queue': [[6, 1, 'sw', 'stand'], [6, 2, 'sw', 'stand'], [6, 3, 'sw', 'stand'], [5, 1, 'sw', 'stand'], [5, 2, 'sw', 'stand'], [5, 3, 'sw', 'stand']],
  'ops.help': [[1, 6, 'ne', 'stand'], [3, 6, 'ne', 'stand'], [5, 6, 'ne', 'stand'], [0, 5, 'se', 'stand']],
  'ops.mechanic': [[2, 6, 'nw', 'stand'], [4, 6, 'nw', 'stand'], [6, 5, 'nw', 'stand'], [0, 6, 'ne', 'stand']],
  'hq.boss': [[4, 11, 'se', 'stand']],
  'hq.drafting': [[4, 13, 'se', 'stand']],
  'hq.visitor': [[6, 11, 'nw', 'stand'], [6, 12, 'nw', 'stand'], [6, 13, 'nw', 'stand'], [6, 10, 'nw', 'stand'], [5, 12, 'nw', 'stand'], [5, 10, 'nw', 'stand'], [6, 14, 'nw', 'stand'], [5, 14, 'nw', 'stand']],
  'ship.counter': [[14, 17, 'nw', 'stand'], [14, 18, 'nw', 'stand'], [14, 19, 'nw', 'stand'], [13, 19, 'nw', 'stand'], [14, 20, 'nw', 'stand'], [13, 17, 'nw', 'stand']],
  'ship.boss': [[14, 21, 'nw', 'stand']],
  'plaza.bench': PROPS.filter((p) => p.kind === 'bench' && p.x < 15).map((p) => [p.x, p.y, p.dir, 'sit']),
  'cafe.seat': [[4, 17, 'sw', 'sit'], [5, 18, 'nw', 'sit'], [3, 18, 'se', 'sit'], [4, 20, 'sw', 'sit'], [5, 21, 'nw', 'sit'], [3, 21, 'se', 'sit']],
  'cafe.stand': [[6, 18, 'nw', 'stand'], [6, 19, 'nw', 'stand'], [5, 20, 'sw', 'stand'], [6, 21, 'nw', 'stand'], [5, 23, 'ne', 'stand'], [3, 23, 'ne', 'stand'], [6, 23, 'ne', 'stand'], [4, 23, 'ne', 'stand']],
  'park.bench': PROPS.filter((p) => p.kind === 'bench' && p.x > 15).map((p) => [p.x, p.y, p.dir, 'sit']),
  'park.stand': [[20, 18, 'sw', 'stand'], [18, 20, 'se', 'stand'], [22, 20, 'nw', 'stand'], [20, 22, 'ne', 'stand'], [19, 20, 'se', 'stand'], [21, 20, 'nw', 'stand'], [20, 17, 'sw', 'stand'], [23, 20, 'nw', 'stand']],
};
// Where newcomers appear: drivers and mechanics leave the coordination office, everyone else comes from the café.
export const SPAWN = { driver: [3, 4], mechanic: [3, 4], orchestrator: [3, 4], boss: [4, 11], default: [3, 19] };
// When every spot of a kind is taken, the overflow stands on these tiles of the same area instead of stacking up.
export const OVERFLOW = {
  code: [[9, 3], [10, 3], [12, 3], [13, 3], [14, 3], [9, 4], [9, 5]],
  review: [[17, 3], [18, 3], [20, 3], [21, 3], [22, 3], [23, 3], [17, 4]],
  checks: [[23, 14]],
  ops: [[0, 4], [1, 4], [2, 4], [4, 4], [5, 4], [6, 4]],
  hq: [[5, 9], [4, 9], [4, 14], [4, 10], [4, 12]],
  ship: [[14, 22], [13, 20], [13, 21]],
  cafe: [[3, 17], [5, 17], [3, 20], [5, 19], [6, 20], [6, 22], [3, 22], [5, 22]],
  park: [[20, 19], [20, 21], [17, 20], [20, 23]],
  plaza: [[9, 10], [9, 11], [9, 12], [9, 13], [10, 9], [11, 9], [12, 9], [13, 9], [14, 10], [14, 11], [14, 12], [14, 13], [10, 14], [11, 14], [12, 14], [13, 14]],
};

// ---- Pathfinding: A* on the 4-connected walkable grid. Deterministic: ties break by insertion order. ---------------
export function findPath(from, to, isFree = walkable) {
  const [sx, sy] = from.map(Math.round);
  const [tx, ty] = to;
  if (sx === tx && sy === ty) return [[tx, ty]];
  const key = (x, y) => y * SIZE + x;
  // The goal may be a seat on a non-walkable tile (a bench is fine; a desk seat is walkable). Allow it explicitly.
  const free = (x, y) => (x === tx && y === ty) || isFree(x, y);
  const open = [[sx, sy]];
  const g = new Map([[key(sx, sy), 0]]);
  const came = new Map();
  const f = new Map([[key(sx, sy), Math.abs(tx - sx) + Math.abs(ty - sy)]]);
  const closed = new Set();
  while (open.length) {
    let bi = 0;
    for (let i = 1; i < open.length; i++) if (f.get(key(...open[i])) < f.get(key(...open[bi]))) bi = i;
    const [x, y] = open.splice(bi, 1)[0];
    const k = key(x, y);
    if (x === tx && y === ty) {
      const path = [[x, y]];
      for (let c = k; came.has(c);) { c = came.get(c); path.unshift([c % SIZE, Math.floor(c / SIZE)]); }
      return path;
    }
    closed.add(k);
    for (const [dx, dy] of Object.values(DIRS)) {
      const nx = x + dx; const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= SIZE || ny >= SIZE || !free(nx, ny)) continue;
      const nk = key(nx, ny);
      if (closed.has(nk)) continue;
      // Turning costs a little, so paths prefer long straight walks along roads over staircases.
      const prev = came.has(k) ? came.get(k) : null;
      const turn = prev !== null && ((x - prev % SIZE) !== dx || (y - Math.floor(prev / SIZE)) !== dy) ? 0.3 : 0;
      const ng = g.get(k) + 1 + turn;
      if (ng >= (g.get(nk) ?? Infinity)) continue;
      came.set(nk, k);
      g.set(nk, ng);
      f.set(nk, ng + Math.abs(tx - nx) + Math.abs(ty - ny));
      if (!open.some(([ox, oy]) => ox === nx && oy === ny)) open.push([nx, ny]);
    }
  }
  return null;
}

// The nearest walkable tile to a point, for characters that find themselves off the grid (a seat, after a resize).
export function nearestWalkable([x, y]) {
  const rx = Math.round(x); const ry = Math.round(y);
  if (walkable(rx, ry)) return [rx, ry];
  for (let r = 1; r < SIZE; r++) {
    for (let dx = -r; dx <= r; dx++) for (const dy of [-r, r]) if (walkable(rx + dx, ry + dy)) return [rx + dx, ry + dy];
    for (let dy = -r + 1; dy < r; dy++) for (const dx of [-r, r]) if (walkable(rx + dx, ry + dy)) return [rx + dx, ry + dy];
  }
  return [7, 7];
}

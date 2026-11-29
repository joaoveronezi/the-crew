// The Crew City: the dashboard's state model, visual behavior, movement, rendering order, art and server routes.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { request } from 'node:http';
import { after, before, describe, test } from 'node:test';
import { checkTransition, TRANSITIONS } from '../skill/lib.mjs';
import { shapeErrors, withDefaults } from '../skill/contract.mjs';
import { ACTIVE_STAGES, STAGES, freshEvents, inferPhase, normalize, replayAt, stageOf, timeline } from '../skill/city/model.mjs';
import { FINISHED_CREWS_SHOWN, buildingStatus, cast, intents, moments, momentsFor, packageTone } from '../skill/city/behavior.mjs';
import { BUBBLE_MS, RUN_SPEED, Sim } from '../skill/city/sim.mjs';
import { OVERFLOW, SPAWN, SPOTS, findPath, walkable } from '../skill/city/world.mjs';
import { before as drawnBefore, depthSort } from '../skill/city/render.mjs';
import { ANIMS, CHAR_H, CHAR_W, makeLook, paintBuilding, paintCharacter, paintGround } from '../skill/city/art.mjs';

const DEMO = new URL('../skill/city/demo/', import.meta.url);

// ---- Builders ----------------------------------------------------------------------------------------------------
const T = Date.parse('2026-01-01T10:00:00Z');
const at = (s) => new Date(T + s * 1000).toISOString().replace(/\.\d+Z$/, 'Z');
const task = (id, over = {}) => ({ id, title: `title ${id}`, issue: id.replace(/\D/g, '') || null, depends_on: [], talk: [], state: 'none', phase: null, driver: null, ...over });
const live = (phase, over = {}) => ({ phase, driver: { pid: 1, alive: true }, heartbeat: at(0), ...over });
const snap = (tasks, over = {}) => ({ run: 'r1', delivery: 'local', batches: [{ name: 'b', max_parallel: 2, orchestrator: { alive: true }, tasks }], talk: [{ ts: at(0), type: 'orchestrator_started', by: 'orchestrator', batch: 'b' }], ...over });
const state = (tasks, over, now = T + 10_000) => normalize(snap(tasks, over), { now });
const stage = (t, over) => state([t], over).tasks[t.id].stage;

// The demo as the server serves it: the real run directory, turned into a snapshot the same way.
function demoSnapshot() {
  const events = readFileSync(new URL('events.jsonl', DEMO), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const contracts = readdirSync(new URL('contracts/', DEMO)).map((f) => JSON.parse(readFileSync(new URL(`contracts/${f}`, DEMO), 'utf8')));
  const batch = JSON.parse(readFileSync(new URL('batches/web.json', DEMO), 'utf8'));
  const msg = (e) => ({ ts: e.ts, type: e.type, by: e.by, ...e.data });
  const byId = Object.fromEntries(contracts.map((c) => [c.id, c]));
  return {
    run: 'demo', delivery: 'local',
    batches: [{ name: 'web', max_parallel: batch.max_parallel, tasks: batch.tasks.map((id) => ({ id, title: byId[id].title, issue: byId[id].issue, depends_on: byId[id].depends_on, version: byId[id].version, models: byId[id].models, talk: events.filter((e) => e.task === id).map(msg) })) }],
    talk: events.filter((e) => ['orchestrator_started', 'batch_done'].includes(e.type)).map((e) => ({ ...msg(e), batch: e.task })),
  };
}

// ---- State model -----------------------------------------------------------------------------------------------------
describe('city state model', () => {
  test('status events win; between them the driver phase places the task', () => {
    assert.equal(stage(task('A', live('code'))), 'coding');
    assert.equal(stage(task('A', live('verify'))), 'checking');
    assert.equal(stage(task('A', live('review'))), 'reviewing');
    assert.equal(stage(task('A', live('sync'))), 'syncing');
    assert.equal(stage(task('A', live('handoff'))), 'reporting');
    for (const s of ['needs_replan', 'escalate', 'help', 'blocked', 'abandoned', 'merged', 'needs_human']) assert.equal(stage(task('A', { state: s, ...live(s) })), s);
  });

  test('a task that has not started waits for its dependencies, or for a slot', () => {
    const s = state([task('A1', live('code')), task('B2', { depends_on: ['A1'] }), task('C3')]);
    assert.equal(s.tasks.B2.stage, 'waiting_deps');
    assert.deepEqual(s.tasks.B2.blockedBy, ['A1']);
    assert.equal(s.tasks.C3.stage, 'queued');
    const merged = state([task('A1', { state: 'merged' }), task('B2', { depends_on: ['A1'] })]);
    assert.equal(merged.tasks.B2.stage, 'queued', 'a merged dependency no longer blocks');
  });

  test('a dead driver pauses its task; a retried or replanned one waits to be relaunched', () => {
    assert.equal(stage(task('A', { phase: 'code', driver: { pid: 1, alive: false } })), 'paused');
    assert.equal(stage(task('A', { state: 'replanned', phase: 'needs_replan', driver: { pid: 1, alive: false } })), 'queued');
  });

  test('a driver with a stale heartbeat is flagged as possibly hung, never in replay', () => {
    const t = task('A', live('code', { heartbeat: at(0) }));
    assert.equal(normalize(snap([t]), { now: T + 6 * 60_000 }).tasks.A.hung, true);
    assert.equal(normalize(snap([t]), { now: T + 60_000 }).tasks.A.hung, false);
    assert.equal(normalize(snap([t]), { now: T + 6 * 60_000, replay: true }).tasks.A.hung, false);
  });

  test('merge authorization: ready is never merged; github waits for you, a rehearsal never merges', () => {
    const ready = task('A', { state: 'ready_to_merge' });
    assert.equal(stage(ready), 'ready_to_merge');
    assert.equal(STAGES.ready_to_merge.who, 'boss');
    assert.equal(stage(ready, { delivery: 'github' }), 'awaiting_merge');
    assert.equal(STAGES.awaiting_merge.who, 'user');
    assert.equal(stageOf(ready, {}, 'local', true), 'rehearsed');
    const s = state([ready]);
    assert.equal(s.progress.merged, 0);
    assert.equal(buildingStatus(s).ship.delivered, 0, 'no package on the delivered pile before the merge');
    assert.equal(buildingStatus(state([task('A', { state: 'merged' })])).ship.delivered, 1);
  });

  test('human escalation: blocked and needs_human alert you; replans and escalations alert the boss', () => {
    const s = state([task('A', { state: 'blocked' }), task('B', { state: 'needs_replan' }), task('C', { state: 'escalate' }), task('D', { state: 'help' })]);
    assert.deepEqual(s.alerts.map((a) => [a.task, a.who]), [['A', 'user'], ['B', 'boss'], ['C', 'boss']]);
    assert.equal(buildingStatus(s).hq.alert, 'user');
    assert.equal(buildingStatus(state([task('B', { state: 'needs_replan' })])).hq.alert, 'boss');
  });

  test('run status: running, waiting, finished, stopped, planning', () => {
    assert.equal(state([task('A', live('code'))]).status, 'running');
    const idle = { batches: [{ name: 'b', tasks: [task('A', { state: 'needs_replan' })] }] };
    assert.equal(normalize({ run: 'r', ...idle, talk: [{ ts: at(1), type: 'orchestrator_started', batch: 'b' }] }).status, 'waiting');
    assert.equal(state([task('A', { state: 'merged' }), task('B', { state: 'abandoned' })], { batches: [{ name: 'b', tasks: [task('A', { state: 'merged' }), task('B', { state: 'abandoned' })] }] }).status, 'finished');
    assert.equal(normalize({ run: 'r', batches: [{ name: 'b', tasks: [task('A', { phase: 'code', driver: { alive: false }, talk: [{ ts: at(1), type: 'driver_launched' }] })] }], talk: [] }).status, 'stopped');
    assert.equal(normalize({ run: 'r', batches: [{ name: 'b', tasks: [task('A')] }], talk: [] }).status, 'planning');
    assert.equal(normalize({ error: 'x' }), null);
  });

  test('unknown events and phases are tolerated, never shown as progress', () => {
    const t = task('A', { phase: 'teleport', driver: { alive: true }, talk: [{ ts: at(1), type: 'something_new', by: 'driver' }] });
    assert.equal(stage(t), 'paused');
    assert.deepEqual(momentsFor({ type: 'something_new', task: 'A' }, state([t])), []);
    assert.equal(stage(task('A', { state: 'mystery' })), 'paused');
  });

  test('event dedupe: a snapshot seen twice yields nothing new; identical events are kept apart', () => {
    const talk = [{ ts: at(1), type: 'checks', by: 'driver', failed: [] }, { ts: at(1), type: 'checks', by: 'driver', failed: [] }];
    const s = state([task('A', live('verify', { talk }))]);
    const seen = new Set();
    assert.equal(freshEvents(s, seen).length, 3, 'orchestrator_started + two checks with the same second');
    assert.equal(freshEvents(s, seen).length, 0);
    const more = state([task('A', live('review', { talk: [...talk, { ts: at(2), type: 'round', step: 'reviewer', verdict: 'approve' }] }))]);
    assert.deepEqual(freshEvents(more, seen).map((e) => e.type), ['round']);
  });
});

// ---- Replay -----------------------------------------------------------------------------------------------------------
describe('replay', () => {
  test('phases are inferred from the driver loop order', () => {
    const e = (s, type, extra = {}) => ({ ts: at(s), type, ...extra });
    const talk = [e(0, 'driver_launched', { reason: 'start' }), e(30, 'round', { step: 'coder', status: 'implemented', round: 1 })];
    assert.equal(inferPhase(talk.slice(0, 1), T + 2000), 'prepare');
    assert.equal(inferPhase(talk.slice(0, 1), T + 20_000), 'code');
    assert.equal(inferPhase(talk, T + 31_000), 'verify');
    assert.equal(inferPhase([...talk, e(40, 'checks', { failed: [{ id: 'AC1', code: 1 }] })], T + 41_000), 'code');
    const green = [...talk, e(40, 'checks', { failed: [] })];
    assert.equal(inferPhase(green, T + 41_000), 'review');
    const rejected = [...green, e(50, 'round', { step: 'reviewer', verdict: 'changes_requested' })];
    assert.equal(inferPhase(rejected, T + 51_000), 'code');
    const approved = [...green, e(50, 'round', { step: 'reviewer', verdict: 'approve' })];
    assert.equal(inferPhase(approved, T + 51_000), 'sync');
    assert.equal(inferPhase(approved, T + 60_000), 'handoff');
    assert.equal(inferPhase(approved, T + 60_000, 'github'), 'ci');
    assert.equal(inferPhase([...approved, e(55, 'rebase_needed')], T + 56_000), 'sync');
  });

  test('the demo replays the coding/review loop, a failed check, a replan, triage and every merge in order', () => {
    const full = demoSnapshot();
    const { start, end } = timeline(full);
    const stagesOf = (id) => {
      const seen = [];
      for (let t = start; t <= end; t += 1000) {
        const s = normalize(replayAt(full, t), { now: t, replay: true }).tasks[id].stage;
        if (seen.at(-1) !== s) seen.push(s);
      }
      return seen;
    };
    const dark = stagesOf('DARK-1');
    assert.deepEqual(dark.filter((s) => ACTIVE_STAGES.has(s) || ['ready_to_merge', 'merged'].includes(s)).slice(0, 4), ['preparing', 'coding', 'checking', 'coding']);
    assert.ok(dark.indexOf('ready_to_merge') < dark.indexOf('merged'), 'ready before merged');
    assert.ok(stagesOf('LOGIN-1').includes('needs_replan'));
    assert.ok(stagesOf('SEARCH-1').includes('help'));
    const dep = stagesOf('DARK-2');
    assert.equal(dep[0], 'waiting_deps');
    const darkMerged = (() => { for (let t = start; ; t += 1000) if (normalize(replayAt(full, t), { now: t, replay: true }).tasks['DARK-1'].stage === 'merged') return t; })();
    for (let t = start; t < darkMerged; t += 1000) {
      const s = normalize(replayAt(full, t), { now: t, replay: true });
      assert.ok(!ACTIVE_STAGES.has(s.tasks['DARK-2'].stage), 'the dependant never works before its dependency is merged');
    }
    const last = normalize(replayAt(full, end), { now: end, replay: true });
    assert.equal(last.status, 'finished');
    assert.equal(last.progress.merged, 4);
  });

  test('replay is deterministic: the same moment rebuilds the same state', () => {
    const full = demoSnapshot();
    const { start } = timeline(full);
    for (const s of [10, 120, 200, 333]) assert.deepEqual(replayAt(full, start + s * 1000), replayAt(full, start + s * 1000));
  });

  test('the demo fixture is a valid run: contracts pass the contract checks, events obey the state machine', () => {
    for (const f of readdirSync(new URL('contracts/', DEMO))) {
      const c = withDefaults(JSON.parse(readFileSync(new URL(`contracts/${f}`, DEMO), 'utf8')));
      assert.deepEqual(shapeErrors(c), [], f);
    }
    const events = readFileSync(new URL('events.jsonl', DEMO), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const st = {};
    for (const e of events) {
      if (!(e.type in TRANSITIONS) || e.task === '-') continue;
      assert.equal(checkTransition(st[e.task] ?? 'none', e.type), null, `${e.task}: ${st[e.task] ?? 'none'} → ${e.type}`);
      st[e.task] = e.type;
    }
    assert.deepEqual([...new Set(Object.values(st))], ['merged']);
  });
});

// ---- Visual behavior --------------------------------------------------------------------------------------------------
describe('visual behavior', () => {
  const actorsOf = (s) => cast(s).map((a) => a.id);

  test('characters are tied to real agents: boss, an orchestrator per batch, a driver per task, coder and reviewer once they exist', () => {
    const s = state([task('A', live('code', { talk: [{ ts: at(1), type: 'driver_launched', reason: 'start' }] })), task('B', { depends_on: ['A'] })]);
    assert.deepEqual(actorsOf(s), ['boss', 'orchestrator:b', 'driver:A', 'coder:A', 'driver:B']);
    const reviewing = state([task('A', live('review'))]);
    assert.ok(actorsOf(reviewing).includes('reviewer:A'));
    assert.ok(actorsOf(state([task('A', { state: 'help', phase: 'help' })])).includes('mechanic:A'));
  });

  test('coding, checks, review, waiting and delivery each have their own place and activity', () => {
    const s = state([
      task('A', live('code', { child: true, activity: { role: 'coder', done: false } })),
      task('B', live('verify', { step: { text: 'check AC1: npm test' } })),
      task('C', live('review', { child: true, activity: { role: 'reviewer', done: false } })),
      task('D', { depends_on: ['A'] }),
      task('E', live('sync')),
    ]);
    const i = intents(s);
    assert.deepEqual([i['coder:A'].spot, i['coder:A'].activity], ['code.seat', 'type']);
    assert.deepEqual([i['driver:A'].spot, i['driver:A'].drop], ['code.wait', 'coder']);
    assert.deepEqual([i['driver:B'].spot, i['driver:B'].activity, i['driver:B'].drop], ['checks.operator', 'operate', 'lane']);
    assert.match(i['driver:B'].hint, /AC1/);
    assert.deepEqual([i['reviewer:C'].spot, i['reviewer:C'].activity], ['review.seat', 'review']);
    assert.deepEqual([i['driver:D'].spot, i['driver:D'].icon], ['plaza.bench', 'clock']);
    assert.match(i['driver:D'].hint, /A to be merged/);
    assert.equal(i['driver:E'].spot, 'ship.counter');
    assert.equal(i['coder:C'].spot, 'cafe.seat', 'a coder whose change is in review rests');
  });

  test('a coder waiting between calls is not shown typing', () => {
    const i = intents(state([task('A', live('code', { child: false }))]));
    assert.equal(i['coder:A'].activity, 'wait');
  });

  test('review rejection and failed checks send a rejected package back to the coder', () => {
    const rejected = task('A', live('code', { talk: [{ ts: at(1), type: 'round', step: 'reviewer', verdict: 'changes_requested', round: 1 }] }));
    assert.equal(packageTone(state([rejected]).tasks.A), 'rejected');
    const failed = task('A', live('code', { talk: [{ ts: at(1), type: 'checks', failed: [{ id: 'AC1', code: 1 }], passed: [] }] }));
    assert.equal(packageTone(state([failed]).tasks.A), 'rejected');
    assert.equal(packageTone(state([task('A', live('sync'))]).tasks.A), 'approved');
    assert.equal(packageTone(state([task('A', { state: 'ready_to_merge' })], { delivery: 'github' }).tasks.A), 'sealed');
  });

  test('replanning sends the driver to HQ and the boss to the drafting table', () => {
    const i = intents(state([task('A', { state: 'needs_replan', phase: 'needs_replan' })]));
    assert.deepEqual([i['driver:A'].spot, i['driver:A'].urgent, i['driver:A'].drop], ['hq.visitor', true, 'drafting']);
    assert.equal(i.boss.spot, 'hq.drafting');
  });

  test('a github PR waits at the delivery station; a local hand-off waits on the boss’s desk', () => {
    assert.equal(intents(state([task('A', { state: 'ready_to_merge' })]))['driver:A'].drop, 'boss');
    assert.equal(intents(state([task('A', { state: 'ready_to_merge' })], { delivery: 'github' }))['driver:A'].drop, 'outbox');
  });

  test('moments come from real events only, with deterministic words', () => {
    const s = state([task('A', live('review'))]);
    assert.deepEqual(momentsFor({ type: 'round', step: 'reviewer', verdict: 'approve', task: 'A' }, s), [{ actor: 'reviewer:A', text: 'Approved!', anim: 'stamp' }]);
    assert.equal(momentsFor({ type: 'checks', failed: [{ id: 'x' }], task: 'A' }, s)[0].text, '1 check failed!');
    assert.equal(momentsFor({ type: 'merged', task: 'A' }, s)[0].visit, 'ship.boss');
    assert.deepEqual(moments(s, []), []);
  });

  test('big runs stay readable: only the most recently finished crews stay in the park', () => {
    const done = Array.from({ length: 10 }, (_, i) => task(`T${i}`, { state: 'merged', phase: 'merged', talk: [{ ts: at(i), type: 'merged' }] }));
    const drivers = cast(state(done)).filter((a) => a.role === 'driver');
    assert.equal(drivers.length, FINISHED_CREWS_SHOWN);
    assert.ok(drivers.some((a) => a.task === 'T9') && !drivers.some((a) => a.task === 'T0'));
  });
});

// ---- World and movement -------------------------------------------------------------------------------------------------
describe('world and movement', () => {
  test('every spot is reachable from every spawn point, with 4-connected steps over walkable tiles', () => {
    for (const spawn of Object.values(SPAWN)) {
      for (const [key, list] of Object.entries(SPOTS)) {
        for (const [x, y] of list) {
          const path = findPath(spawn, [x, y]);
          assert.ok(path, `${key} ${x},${y} from ${spawn}`);
          for (let i = 1; i < path.length; i++) {
            assert.equal(Math.abs(path[i][0] - path[i - 1][0]) + Math.abs(path[i][1] - path[i - 1][1]), 1);
            if (i < path.length - 1) assert.ok(walkable(...path[i]));
          }
        }
      }
    }
    assert.equal(findPath([7, 7], [23, 12]), null, 'a tile walled in by the factory, a machine and the belt');
    assert.deepEqual(findPath([7, 7], [7, 15]), findPath([7, 7], [7, 15]), 'deterministic');
  });

  test('spots and overflow tiles never overlap', () => {
    const tiles = [...Object.values(SPOTS).flat(), ...Object.values(OVERFLOW).flat()].map(([x, y]) => `${x},${y}`);
    assert.equal(new Set(tiles).size, tiles.length);
  });

  const cast1 = (ids, role = 'coder') => ids.map((id) => ({ id: `${role}:${id}`, role, task: id, name: id }));

  test('concurrent agents get distinct spots; extras overflow instead of stacking', () => {
    const sim = new Sim();
    const ids = Array.from({ length: 9 }, (_, i) => `T${i}`);
    const c = cast1(ids);
    sim.sync(c, Object.fromEntries(c.map((a) => [a.id, { spot: 'code.seat', activity: 'type' }])), { instant: true });
    const tiles = [...sim.actors.values()].map((a) => `${a.slot.x},${a.slot.y}`);
    assert.equal(new Set(tiles).size, 9);
    assert.equal([...sim.actors.values()].filter((a) => a.slot.index >= 0).length, SPOTS['code.seat'].length);
    for (const a of sim.actors.values()) assert.deepEqual([a.x, a.y], [a.slot.x, a.slot.y], 'instant placement on load');
  });

  test('characters walk at their speed, and an interrupted walk turns from where it is instead of jumping', () => {
    const sim = new Sim();
    const c = cast1(['A'], 'driver');
    sim.sync(c, { 'driver:A': { spot: 'ops.queue' } }, { instant: true });
    const a = sim.actors.get('driver:A');
    sim.sync(c, { 'driver:A': { spot: 'checks.operator' } }, { now: 0 });
    assert.ok(a.walking);
    let prev = [a.x, a.y];
    for (let t = 1; t <= 20; t++) {
      sim.step(0.05, t * 50);
      assert.ok(Math.hypot(a.x - prev[0], a.y - prev[1]) <= RUN_SPEED * 0.05 + 1e-9, 'no teleports');
      prev = [a.x, a.y];
    }
    sim.sync(c, { 'driver:A': { spot: 'hq.visitor' } }, { now: 1000 });
    const next = a.path[0];
    assert.ok(Math.abs(next[0] - a.x) + Math.abs(next[1] - a.y) <= 1.0001, 'the new route starts at the tile being walked to');
    for (let t = 0; t < 400 && a.walking; t++) sim.step(0.05, 1000 + t * 50);
    assert.deepEqual([a.x, a.y], [a.slot.x, a.slot.y]);
    assert.equal(a.slot.key, 'hq.visitor');
    assert.equal(a.dir, a.slot.facing);
  });

  test('rapid events never pile up: the newest moment replaces the last, the newest intent wins', () => {
    const sim = new Sim();
    const c = cast1(['A'], 'driver');
    sim.sync(c, { 'driver:A': { spot: 'code.wait' } }, { instant: true });
    const spots = ['checks.operator', 'review.wait', 'code.wait', 'checks.operator', 'ship.counter'];
    spots.forEach((spot, i) => { sim.sync(c, { 'driver:A': { spot } }, { now: i * 10 }); sim.react([{ actor: 'driver:A', text: `m${i}`, anim: 'talk' }], i * 10); sim.step(0.01, i * 10); });
    const a = sim.actors.get('driver:A');
    assert.equal(a.moment.text, 'm4');
    assert.equal(a.slot.key, 'ship.counter');
    assert.equal(sim.taken.size, 1, 'old spots are released');
    sim.step(0.01, 10_000 + BUBBLE_MS);
    assert.equal(a.moment, null, 'bubbles expire');
  });

  test('a refresh rebuilds the same picture: the same state places the same characters on the same spots', () => {
    const s = state([task('A', live('code', { child: true, activity: { role: 'coder' } })), task('B', live('verify')), task('C', { depends_on: ['A'] })]);
    const place = () => { const sim = new Sim(); const c = cast(s); sim.sync(c, intents(s, c), { instant: true }); return [...sim.actors.values()].map((a) => [a.id, a.x, a.y]).sort(); };
    assert.deepEqual(place(), place());
  });

  test('characters that leave the cast walk off and are cleaned up, with their spots released', () => {
    const sim = new Sim();
    const c = cast1(['A', 'B']);
    sim.sync(c, Object.fromEntries(c.map((a) => [a.id, { spot: 'cafe.seat' }])), { instant: true });
    sim.sync(c.slice(0, 1), { 'coder:A': { spot: 'cafe.seat' } }, { now: 0 });
    assert.equal(sim.actors.get('coder:B').leaving, true);
    assert.equal(sim.taken.size, 1);
    for (let t = 0; t < 600 && sim.actors.has('coder:B'); t++) sim.step(0.05, t * 50);
    assert.equal(sim.actors.has('coder:B'), false);
    sim.sync([], {}, { instant: true });
    assert.equal(sim.actors.size, 0);
    assert.equal(sim.taken.size, 0);
  });

  test('the whole demo simulates deterministically', () => {
    const run = () => {
      const full = demoSnapshot();
      const { start, end } = timeline(full);
      const sim = new Sim();
      for (let t = start, now = 0; t <= end; t += 500, now += 500) {
        const s = normalize(replayAt(full, t), { now: t, replay: true });
        const c = cast(s);
        sim.sync(c, intents(s, c), { now });
        for (let k = 0; k < 5; k++) sim.step(0.1, now + k * 100);
      }
      return [...sim.actors.values()].map((a) => `${a.id}@${a.x.toFixed(3)},${a.y.toFixed(3)}`).sort();
    };
    assert.deepEqual(run(), run());
  });
});

// ---- Rendering order and art ---------------------------------------------------------------------------------------------
describe('rendering', () => {
  const rect = { l: 0, t: 0, r: 10, b: 10 };
  test('depth: a character beside a long building is drawn in front of it; a package sits on its desk', () => {
    const building = { box: [1, 5, 1, 4], layer: 0, rect, id: 'b' };
    const side = { box: [5.2, 5.8, 1.2, 1.8], layer: 1, rect, id: 'c' };
    assert.ok(drawnBefore(building, side), 'by x + y alone the character would be hidden');
    assert.deepEqual(depthSort([side, building]).map((i) => i.id), ['b', 'c']);
    const desk = { box: [10, 11, 5, 6], layer: 0, rect, id: 'desk' };
    const pkg = { box: [10.2, 10.8, 5.2, 5.8], layer: 2, rect, id: 'pkg' };
    const coder = { box: [10.2, 10.8, 4.2, 4.8], layer: 1, rect, id: 'coder' };
    assert.deepEqual(depthSort([pkg, desk, coder]).map((i) => i.id), ['coder', 'desk', 'pkg']);
  });

  test('the art is deterministic and every animation frame fits its frame', () => {
    assert.deepEqual(paintGround().pix.data, paintGround().pix.data);
    assert.deepEqual(paintBuilding('hq').pix.data, paintBuilding('hq').pix.data);
    for (const role of ['boss', 'orchestrator', 'driver', 'coder', 'reviewer', 'mechanic']) {
      const look = makeLook(role, 42);
      assert.deepEqual(makeLook(role, 42), look);
      for (const [name, a] of Object.entries(ANIMS)) a.frames.forEach((_, i) => {
        const p = paintCharacter(look, name, i, 'front');
        assert.equal(p.w, CHAR_W); assert.equal(p.h, CHAR_H);
        assert.ok(p.data.some((v, k) => k % 4 === 3 && v === 255), `${role} ${name} ${i} draws something`);
      });
    }
  });
});

// ---- Server --------------------------------------------------------------------------------------------------------------
describe('dashboard server', () => {
  let proc; let port;
  before(async () => {
    proc = spawn(process.execPath, ['skill/dashboard.mjs', '--port', String(5100 + Math.floor(Math.random() * 400))], { stdio: ['ignore', 'pipe', 'pipe'] });
    port = await new Promise((res, rej) => {
      proc.stdout.on('data', (d) => { const m = String(d).match(/127\.0\.0\.1:(\d+)/); if (m) res(Number(m[1])); });
      proc.on('exit', (c) => rej(new Error(`dashboard exited ${c}`)));
    });
  });
  after(() => proc?.kill());
  const get = (path, headers = {}) => fetch(`http://127.0.0.1:${port}${path}`, { headers });

  test('serves the city with a strict CSP, keeps the chat, and only its own module files', async () => {
    const city = await get('/');
    assert.equal(city.status, 200);
    assert.match(city.headers.get('content-security-policy'), /script-src 'self'/);
    assert.match(await city.text(), /The Crew City/);
    assert.match(await (await get('/chat')).text(), /<title>Crew Live/);
    const mod = await get('/city/app.mjs');
    assert.equal(mod.status, 200);
    assert.match(mod.headers.get('content-type'), /javascript/);
    for (const bad of ['/city/../dashboard.mjs', '/city/%2e%2e/lib.mjs', '/city/demo/events.jsonl', '/city/nope.mjs', '/skill/lib.mjs']) assert.equal((await get(bad)).status, 404, bad);
  });

  test('refuses other hosts and other methods', async () => {
    const status = await new Promise((res, rej) => request({ host: '127.0.0.1', port, path: '/replay?demo=1', headers: { host: 'evil.example' } }, (r) => { r.resume(); res(r.statusCode); }).on('error', rej).end());
    assert.equal(status, 421, 'a rebound domain can’t read the runs');
    assert.equal((await fetch(`http://127.0.0.1:${port}/`, { method: 'POST' })).status, 405);
  });

  test('replays the demo from its run directory, and refuses unknown runs', async () => {
    const r = await get('/replay?demo=1');
    assert.equal(r.status, 200);
    const s = await r.json();
    assert.equal(s.demo, true);
    assert.equal(s.delivery, 'local');
    assert.deepEqual(s.batches[0].tasks.map((t) => t.id), ['DARK-1', 'LOGIN-1', 'DARK-2', 'SEARCH-1']);
    assert.ok(s.batches[0].tasks.find((t) => t.id === 'SEARCH-1').talk.some((m) => m.type === 'triage' && m.action === 'retry' && m.reason));
    assert.equal((await get('/replay?run=../../etc')).status, 404);
  });
});

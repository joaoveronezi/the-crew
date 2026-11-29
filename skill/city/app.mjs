// The Crew City page: picks a data source (live stream, replay of a recorded run, or the demo), keeps the
// authoritative state (model.mjs), turns it into intents and moments (behavior.mjs), lets the simulation (sim.mjs)
// walk the characters there, draws them (render.mjs), and keeps the panels in step.
// Everything from a run is shown with textContent: agent output can contain anything.
import { makeLook, paintCharacter } from './art.mjs';
import { BUILDING_QUEUE, BUILDING_STAGES, ROLES, buildingStatus, cast, intents, moments, tag } from './behavior.mjs';
import { FINISHED, STAGES, freshEvents, normalize, replayAt, timeline } from './model.mjs';
import { Renderer } from './render.mjs';
import { Sim, hash } from './sim.mjs';
import { Sprites } from './sprites.mjs';
import { PLACES } from './world.mjs';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
const store = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch { /* storage blocked */ } return null; };
const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const hm = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dur = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s` : `${Math.floor(s / 3600)}h ${String(Math.floor(s / 60) % 60).padStart(2, '0')}m`; };
const money = (n) => `$${(n ?? 0).toFixed(2)}`;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// ---- Where the data comes from ----------------------------------------------------------------------------------
const params = new URLSearchParams(location.search);
const MODE = params.has('demo') ? 'demo' : params.has('replay') ? 'replay' : 'live';
const RUN = params.get('replay') ?? params.get('run') ?? store('crew-city-run') ?? '';
const reducedQuery = matchMedia('(prefers-reduced-motion: reduce)');
const opts = {
  labels: store('crew-city-labels') === '1',
  tags: store('crew-city-tags') !== '0',
  reduced: store('crew-city-motion') === '1' || reducedQuery.matches,
};

const sprites = new Sprites();
const sim = new Sim({ reducedMotion: opts.reduced });
const canvas = $('city');
const renderer = new Renderer(canvas, sprites, sim);

let state = null; // the normalized run (model.mjs)
let status = buildingStatus(null);
let runs = [];
let seen = new Set(); // event keys already turned into moments
let selected = null; // { type: 'actor' | 'place' | 'task', id }
let hover = null;
let highlightTask = null;
let following = null;
let stale = false;
let simNow = 0; // the simulation's own clock (ms); it runs faster during fast replays
let fatal = null;

// Replay and demo: the whole recording, and where the playhead is.
const replay = { full: null, start: 0, end: 0, at: 0, playing: true, speed: 3, lastBuilt: -Infinity };

// ---- From a snapshot to the city -------------------------------------------------------------------------------
// Apply a new authoritative state. `instant` snaps everyone into place (first load, a seek, a long gap).
function apply(next, { instant = false, recentSince = null } = {}) {
  const prevStatus = state?.status;
  const runChanged = state && next && state.run !== next.run;
  if (runChanged) { sim.actors.clear(); sim.taken.clear(); seen = new Set(); selected = null; highlightTask = null; following = null; instant = true; }
  state = next;
  status = buildingStatus(state);
  const cs = cast(state);
  sim.sync(cs, intents(state, cs), { instant, now: simNow });
  sprites.prune(new Set(cs.map((c) => `${c.role}:${hash(c.id)}`)));
  if (state) {
    const fresh = instant ? (freshEvents(state, seen), []) : freshEvents(state, seen).filter((e) => recentSince == null || Date.parse(e.ts) >= recentSince);
    sim.react(moments(state, fresh), simNow);
    if (!instant && prevStatus && prevStatus !== 'finished' && state.status === 'finished') {
      sim.react(cs.map((c) => ({ actor: c.id, text: c.role === 'boss' ? 'All done. Great run, crew!' : null, anim: 'cheer' })), simNow);
    }
    if (fresh.length) freshLog = new Set(fresh.map((e) => `${e.task}|${e.ts}|${e.type}`));
  }
  // The panels are DOM: rebuild them only when what they show changed, not on every replay step.
  const sig = state ? `${state.run}|${state.status}|${state.events.length}|${state.order.map((id) => `${state.tasks[id].stage}:${state.tasks[id].busyRole}`).join(',')}|${sim.actors.size}` : '';
  if (sig !== panelSig) { panelSig = sig; renderPanels(); } else renderTop();
}
let panelSig = null;

// ---- Live: the dashboard's stream --------------------------------------------------------------------------------
let lastHeard = 0;
let connected = false;
function connectLive() {
  const es = new EventSource(`/stream?run=${encodeURIComponent(RUN)}`);
  es.onopen = () => { connected = true; };
  es.addEventListener('ping', () => { lastHeard = Date.now(); });
  es.onmessage = (m) => {
    lastHeard = Date.now();
    connected = true;
    const p = JSON.parse(m.data);
    runs = p.runs ?? [];
    const wasStale = stale;
    setStale(false);
    if (p.run) store('crew-city-run', p.run);
    rawSnapshot = p.snapshot && !p.snapshot.error ? p.snapshot : null;
    const next = rawSnapshot ? normalize(rawSnapshot, { now: Date.now() }) : null;
    if (p.snapshot?.error) showBanner(`Can’t read the run: ${p.snapshot.error}`);
    else if (!p.run) showBanner('No runs yet. Start one with /crew in Claude Code and it appears here, or watch the demo (⚙).', 'info');
    else hideBanner();
    // The first snapshot, or one after a gap, places everyone where they are now instead of replaying history.
    apply(next, { instant: !state || wasStale, recentSince: Date.now() - 60_000 });
  };
  es.onerror = () => { connected = false; };
  // A quiet run still pings every 15 s; silence means the connection (or the dashboard) is gone.
  setInterval(() => {
    const silent = Date.now() - lastHeard > 40_000;
    if ((!connected && Date.now() - lastHeard > 4000) || silent) setStale(true);
    // Recompute what depends on the clock (elapsed time, hung drivers) without new data.
    if (state && rawSnapshot && !stale) { const s = normalize(rawSnapshot, { now: Date.now() }); if (s) { state = s; renderTop(); } }
  }, 5000);
}
// The last raw snapshot, to recompute clock-dependent fields (elapsed, hung drivers) between pushes.
let rawSnapshot = null;
function setStale(v) {
  if (stale === v) return;
  stale = v;
  document.querySelector('.stage').classList.toggle('stale', v);
  if (v) showBanner(`Connection to the dashboard lost${lastHeard ? ` at ${hm(lastHeard)}` : ''}. This is the last known state, not live activity. Reconnecting…`);
  else hideBanner();
  renderTop();
}

// ---- Replay and demo -----------------------------------------------------------------------------------------------
async function loadReplay() {
  const url = MODE === 'demo' ? '/replay?demo=1' : `/replay?run=${encodeURIComponent(RUN)}`;
  let full;
  try {
    const r = await fetch(url, { cache: 'no-store' });
    full = await r.json();
    if (!r.ok) throw new Error(full.error ?? r.statusText);
  } catch (e) { showBanner(`Can’t load ${MODE === 'demo' ? 'the demo' : `run ${RUN}`}: ${e.message}`); return; }
  replay.full = full;
  ({ start: replay.start, end: replay.end } = timeline(full));
  replay.at = replay.start;
  replay.speed = Number(store('crew-city-speed') ?? 3) || 3;
  $('speed').value = String(replay.speed);
  $('replay').hidden = false;
  $('replay-badge').textContent = MODE === 'demo' ? 'DEMO' : 'REPLAY';
  showBanner(MODE === 'demo' ? 'Demo: a recorded example run, not live activity.' : `Replay of ${full.run}: recorded events, not live activity.`, 'info');
  buildReplay({ instant: true });
}
function buildReplay({ instant = false } = {}) {
  const snap = replayAt(replay.full, replay.at);
  rawSnapshot = snap;
  apply(normalize(snap, { now: replay.at, replay: true }), { instant });
  replay.lastBuilt = replay.at;
}
function seek(t) {
  replay.at = Math.max(replay.start, Math.min(replay.end, t));
  buildReplay({ instant: true });
}
function advanceReplay(dt) {
  if (!replay.full || !replay.playing) return;
  replay.at = Math.min(replay.end, replay.at + dt * 1000 * replay.speed);
  // Rebuild every 500 ms of recording: events carry second timestamps, and some phases are inferred from time.
  if (replay.at - replay.lastBuilt >= 500 || replay.at >= replay.end) buildReplay();
  if (replay.at >= replay.end) { replay.playing = false; renderReplayBar(); }
}

// ---- The frame loop --------------------------------------------------------------------------------------------------
// Full frame rate only while something moves; otherwise the sprites' own pace (8 fps). Nothing runs while hidden.
let last = performance.now();
let timer = null;
let frameMs = []; // recent frame costs, for the benchmark readout (?bench)
function loop() {
  timer = null;
  if (document.hidden || fatal) return;
  const t = performance.now();
  const dt = Math.min(0.1, (t - last) / 1000);
  const gap = t - last;
  last = t;
  if (MODE !== 'live') advanceReplay(dt);
  const scale = MODE === 'live' ? 1 : Math.min(4, Math.max(1, replay.speed / 2));
  if (!stale) {
    simNow += dt * 1000 * scale;
    sim.step(dt * scale, simNow);
  }
  if (gap > 3000 && state) apply(state, { instant: true }); // back from a hidden tab: snap to the present
  if (following) {
    const a = sim.actors.get(following);
    if (a) renderer.follow(renderer.actorScene(a), dt); else following = null;
  }
  try {
    const t0 = performance.now();
    renderer.frame({
      now: simNow, status, selected, hover, highlightTask, reduced: opts.reduced || stale, labels: opts.labels, taskTags: opts.tags,
      tagOf: (id) => (state?.tasks[id] ? tag(state.tasks[id]) : id), dimTask: null,
    });
    frameMs.push(performance.now() - t0);
    if (frameMs.length > 120) frameMs.shift();
  } catch (e) {
    fatal = e;
    showBanner(`The city failed to draw (${e.message}). The run is not affected; the chat view still works.`);
    console.error(e);
    return;
  }
  if (MODE !== 'live' && replay.full) renderReplayClock();
  const moving = sim.busy || dragging || following || (MODE !== 'live' && replay.playing);
  if (moving && !stale) requestAnimationFrame(loop);
  else timer = setTimeout(() => requestAnimationFrame(loop), stale ? 1000 : 125);
}
function kick() { if (timer) { clearTimeout(timer); timer = null; requestAnimationFrame(loop); } }
document.addEventListener('visibilitychange', () => { if (!document.hidden) { last = performance.now(); requestAnimationFrame(loop); } });

// ---- Input: pan, zoom, select ------------------------------------------------------------------------------------------
let dragging = false;
const pointers = new Map();
let downAt = null;
let pinch = null;
const dev = (e) => { const r = canvas.getBoundingClientRect(); return { x: (e.clientX - r.left) * renderer.dpr, y: (e.clientY - r.top) * renderer.dpr }; };
canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, dev(e));
  downAt = { ...dev(e), moved: false };
  if (pointers.size === 2) { const [a, b] = [...pointers.values()]; pinch = Math.hypot(a.x - b.x, a.y - b.y); }
  kick();
});
canvas.addEventListener('pointermove', (e) => {
  const p = dev(e);
  if (!pointers.has(e.pointerId)) {
    const h = renderer.hit(p.x, p.y);
    if (JSON.stringify(h) !== JSON.stringify(hover)) { hover = h; canvas.style.cursor = h ? 'pointer' : ''; kick(); }
    return;
  }
  const prev = pointers.get(e.pointerId);
  pointers.set(e.pointerId, p);
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y);
    if (pinch) renderer.zoomAt(d / pinch, (a.x + b.x) / 2, (a.y + b.y) / 2);
    pinch = d;
    downAt.moved = true;
    return;
  }
  if (downAt && Math.hypot(p.x - downAt.x, p.y - downAt.y) > 5 * renderer.dpr) downAt.moved = true;
  if (downAt?.moved) {
    dragging = true; canvas.classList.add('dragging'); following = null;
    renderer.panBy(p.x - prev.x, p.y - prev.y);
  }
});
const up = (e) => {
  pointers.delete(e.pointerId);
  if (pointers.size < 2) pinch = null;
  if (downAt && !downAt.moved && pointers.size === 0) {
    const h = renderer.hit(downAt.x, downAt.y);
    select(h);
  }
  if (!pointers.size) { downAt = null; dragging = false; canvas.classList.remove('dragging'); }
};
canvas.addEventListener('pointerup', up);
canvas.addEventListener('pointercancel', up);
canvas.addEventListener('wheel', (e) => { e.preventDefault(); const p = dev(e); renderer.zoomAt(e.deltaY < 0 ? 1.25 : 0.8, p.x, p.y); kick(); }, { passive: false });
canvas.addEventListener('keydown', (e) => {
  const step = 40 * renderer.dpr;
  const keys = { ArrowLeft: () => renderer.panBy(step, 0), ArrowRight: () => renderer.panBy(-step, 0), ArrowUp: () => renderer.panBy(0, step), ArrowDown: () => renderer.panBy(0, -step),
    '+': () => zoomCenter(1.25), '=': () => zoomCenter(1.25), '-': () => zoomCenter(0.8), 0: () => renderer.fit(), Escape: () => select(null) };
  if (keys[e.key]) { e.preventDefault(); following = null; keys[e.key](); kick(); }
});
const zoomCenter = (f) => { renderer.zoomAt(f, canvas.width / 2, canvas.height / 2); kick(); };
$('zoom-in').onclick = () => zoomCenter(1.25);
$('zoom-out').onclick = () => zoomCenter(0.8);
$('zoom-fit').onclick = () => { following = null; renderer.fit(); kick(); };
$('fullscreen').onclick = () => {
  const on = $('layout').classList.toggle('expanded');
  $('fullscreen').setAttribute('aria-pressed', String(on));
  requestAnimationFrame(() => { renderer.resize(); kick(); });
};
new ResizeObserver(() => { renderer.resize(); kick(); }).observe(canvas);

// Selecting: a character, a place, or a task (which highlights everyone working on it).
function select(target) {
  selected = target;
  highlightTask = target?.type === 'task' ? target.id : target?.type === 'actor' ? sim.actors.get(target.id)?.task ?? null : null;
  if (target?.type !== 'actor') following = null;
  renderInspector();
  renderLists();
  kick();
}
function panTo(scene) { following = null; const from = { ...renderer.cam }; const t0 = performance.now();
  const step = () => { const k = Math.min(1, (performance.now() - t0) / 400); renderer.cam.x = from.x + (scene.x - from.x) * k; renderer.cam.y = from.y + (scene.y - from.y) * k; kick(); if (k < 1) requestAnimationFrame(step); };
  if (opts.reduced) { renderer.cam.x = scene.x; renderer.cam.y = scene.y; kick(); } else step();
}
function selectTask(id) {
  select({ type: 'task', id });
  const a = sim.actors.get(`driver:${id}`);
  if (a) panTo(renderer.actorScene(a));
}
function selectActor(id, pan = true) {
  select({ type: 'actor', id });
  const a = sim.actors.get(id);
  if (a && pan) panTo(renderer.actorScene(a));
}
function selectPlace(id) { select({ type: 'place', id }); panTo(renderer.sceneOfPlace(id)); }

// ---- Panels --------------------------------------------------------------------------------------------------------
function renderPanels() { renderTop(); renderLists(); renderInspector(); renderLog(); }

const STATUS_PILL = {
  running: ['Running', 'blue'], waiting: ['Waiting on a decision', 'amber'], finished: ['Finished', 'green'], stopped: ['Stopped', 'gray'],
  planning: ['Planning', 'violet'], idle: ['No tasks', 'gray'],
};
function renderTop() {
  const pill = $('status');
  if (stale) { pill.textContent = 'Disconnected'; pill.className = 'pill red'; } else if (!state) { pill.textContent = MODE === 'live' ? 'No run' : 'Loading…'; pill.className = 'pill gray'; } else {
    let [label, tone] = STATUS_PILL[state.status] ?? ['Unknown', 'gray'];
    if (state.status === 'waiting' && state.progress.user) label = 'Needs you';
    if (MODE === 'demo') label = `Demo · ${label}`;
    if (MODE === 'replay') label = `Replay · ${label}`;
    pill.textContent = label;
    pill.className = `pill ${MODE === 'live' ? tone : 'violet'}${MODE === 'live' && state.status === 'running' ? ' live' : ''}`;
  }
  const stats = $('stats');
  stats.replaceChildren();
  if (state) {
    const p = state.progress;
    const stat = (icon, value, title) => { const s = el('span', 'stat'); s.title = title; s.append(el('i', null, icon), document.createTextNode(value)); stats.append(s); };
    stat('✓', `${p.merged}/${p.total}`, 'Tasks merged of all tasks');
    stat('⟳', String(p.active), 'Tasks in progress');
    stat('☺', String(state.agents), 'Live agents: orchestrators, drivers, and coder or reviewer calls running now');
    stat('⏱', dur(state.elapsed), MODE === 'live' ? 'Since the run’s first event' : 'Recording time');
    if (state.cost) stat('$', state.cost.toFixed(2), 'Spent on model calls so far');
  }
  // The run picker: live runs, or the recording being played.
  const sel = $('run');
  sel.replaceChildren();
  if (MODE === 'demo') sel.append(new Option('Demo run', ''));
  else if (MODE === 'replay') sel.append(new Option(RUN, RUN));
  else for (const r of runs) sel.append(new Option(`${r.id}${r.active ? ' ●' : ''}`, r.id, false, r.id === state?.run));
  sel.disabled = MODE !== 'live' || runs.length < 2;
  const run = state?.run ?? RUN;
  $('view-chat').href = run && MODE !== 'demo' ? `/chat` : '/chat';
  $('go-replay').href = run ? `/?replay=${encodeURIComponent(run)}` : '/';
  $('go-live').href = run && MODE === 'replay' ? `/?run=${encodeURIComponent(run)}` : '/';
  if (state) document.title = state.progress.user ? `(${state.progress.user}) The Crew City` : 'The Crew City';
}
$('run').onchange = (e) => { location.search = `?run=${encodeURIComponent(e.target.value)}`; };

const MARK = { blue: 'blue', amber: 'amber', green: 'green', red: 'red', gray: '' };
function renderLists() {
  const box = $('run-box');
  box.replaceChildren();
  const alerts = $('alerts');
  alerts.replaceChildren();
  const tasks = $('tasks');
  tasks.replaceChildren();
  const crew = $('crew');
  crew.replaceChildren();
  if (!state) { box.append(el('div', 'muted', MODE === 'live' ? 'Waiting for a run…' : 'Loading…')); return; }
  const p = state.progress;
  box.append(el('div', 'runline', state.run));
  box.append(el('div', 'muted', `${state.batches.map((b) => `batch ${b.name}${b.dryRun ? ' (rehearsal)' : ''}: ${b.orchestrator === 'none' ? 'not started' : b.orchestrator}`).join(' · ')} · ${state.delivery === 'github' ? 'GitHub PRs' : 'local merges'}`));
  const bar = el('div', 'bar');
  bar.setAttribute('role', 'img');
  bar.setAttribute('aria-label', `${p.finished} of ${p.total} tasks finished`);
  const seg = (n, color) => { if (!n) return; const s = el('span'); s.style.width = `${(100 * n) / p.total}%`; s.style.background = `var(--${color})`; bar.append(s); };
  seg(p.merged, 'green'); seg(p.failed, 'red'); seg(p.boss + p.user - state.order.filter((id) => state.tasks[id].stage === 'needs_human').length, 'amber'); seg(p.active, 'blue');
  box.append(bar, el('div', null, `${p.finished} / ${plural(p.total, 'task')} finished (${p.total ? Math.round((100 * p.finished) / p.total) : 0}%)`));

  for (const a of state.alerts) {
    const t = state.tasks[a.task];
    const b = el('button', `alert ${a.who}`, `${a.who === 'user' ? 'Needs you' : 'Waiting on the boss'}: ${tag(t)} · ${STAGES[a.stage].label}`);
    b.type = 'button';
    b.onclick = () => selectTask(a.task);
    alerts.append(b);
  }

  for (const id of state.order) {
    const t = state.tasks[id];
    const li = el('li');
    const b = el('button');
    b.type = 'button';
    b.setAttribute('aria-pressed', String(highlightTask === id));
    b.onclick = () => (highlightTask === id && selected?.type === 'task' ? select(null) : selectTask(id));
    const st = STAGES[t.stage] ?? { label: t.stage, tone: 'gray' };
    b.append(el('span', 'tid', tag(t)), el('span', 'tt', t.title), el('span', `mark ${MARK[st.tone] ?? ''}`), el('span', 'ts', st.label));
    li.append(b);
    tasks.append(li);
  }

  // The crew: the boss and orchestrators by name, the per-task roles grouped.
  const actors = [...sim.actors.values()].filter((a) => !a.leaving);
  const row = (a, name, line, tone) => {
    const li = el('li');
    const b = el('button');
    b.type = 'button';
    b.setAttribute('aria-pressed', String(selected?.type === 'actor' && selected.id === a.id));
    b.onclick = () => selectActor(a.id);
    b.append(avatar(a), el('span', 'cn', name), el('span', `cs ${tone}`, line));
    li.append(b);
    return li;
  };
  for (const a of actors.filter((x) => x.role === 'boss' || x.role === 'orchestrator')) crew.append(row(a, a.name, a.intent?.hint ?? '', a.intent?.activity === 'sleep' ? '' : 'on'));
  for (const role of ['driver', 'coder', 'reviewer', 'mechanic']) {
    const members = actors.filter((a) => a.role === role);
    if (!members.length) continue;
    const working = members.filter((a) => ['type', 'review', 'operate', 'repair'].includes(a.intent?.activity)).length;
    const li = el('li');
    const d = el('details');
    const sum = el('summary', null, `${{ driver: 'Drivers', coder: 'Coders', reviewer: 'Reviewers', mechanic: 'Triage' }[role]} (${members.length})${working ? ` · ${working} working` : ''}`);
    d.append(sum);
    const ul = el('ul', 'crew');
    for (const a of members) ul.append(row(a, a.name, a.intent?.hint ?? '', ['type', 'review', 'operate', 'repair'].includes(a.intent?.activity) ? 'on' : ['frustrated', 'sleep'].includes(a.intent?.activity) ? 'warn' : ''));
    d.append(ul);
    d.open = openGroups.has(role) || members.some((a) => selected?.id === a.id);
    d.ontoggle = () => (d.open ? openGroups.add(role) : openGroups.delete(role));
    li.append(d);
    crew.append(li);
  }
}
const openGroups = new Set(['coder']);
const avatars = new Map();
function avatar(a) {
  const k = `${a.role}:${a.seed}`;
  let src = avatars.get(k);
  if (!src) {
    const pix = paintCharacter(makeLook(a.role, a.seed), 'idle', 0, 'front');
    src = document.createElement('canvas');
    src.width = pix.w; src.height = pix.h;
    src.getContext('2d').putImageData(new ImageData(pix.data, pix.w, pix.h), 0, 0);
    avatars.set(k, src);
  }
  const c = el('canvas');
  c.width = src.width; c.height = src.height;
  c.getContext('2d').drawImage(src, 0, 0);
  c.setAttribute('aria-hidden', 'true');
  return c;
}

// ---- Inspector -------------------------------------------------------------------------------------------------------
function renderInspector() {
  const box = $('inspector');
  const body = $('inspector-body');
  body.replaceChildren();
  if (!selected || !state && selected.type !== 'place') { box.hidden = true; return; }
  box.hidden = false;
  if (selected.type === 'actor') inspectActor(body, selected.id);
  else if (selected.type === 'place') inspectPlace(body, selected.id);
  else inspectTask(body, selected.id);
}
$('inspector-close').onclick = () => select(null);

const dl = (pairs) => { const d = el('dl'); for (const [k, v] of pairs) if (v != null && v !== '') { d.append(el('dt', null, k)); const dd = el('dd'); if (v instanceof Node) dd.append(v); else dd.textContent = String(v); d.append(dd); } return d; };
const linkTo = (text, fn) => { const b = el('button', 'link', text); b.type = 'button'; b.onclick = fn; return b; };
const taskLink = (id) => linkTo(state.tasks[id] ? `${tag(state.tasks[id])} ${state.tasks[id].title}` : id, () => selectTask(id));

function inspectActor(body, id) {
  const a = sim.actors.get(id);
  if (!a) { body.append(el('div', 'muted', 'This character has left the city.')); return; }
  const t = a.task ? state.tasks[a.task] : null;
  body.append(el('h3', null, a.name), el('div', 'sub', ROLES[a.role]?.what ?? a.role));
  body.append(el('div', 'hint', a.intent?.hint ?? ''));
  const model = t && (a.role === 'coder' || a.role === 'reviewer') ? t.models?.[a.role] : null;
  const since = t?.since ? (MODE === 'live' ? Date.now() : replay.at) - Date.parse(t.since) : null;
  body.append(dl([
    ['Task', t ? taskLink(t.id) : null], ['Stage', t ? STAGES[t.stage]?.label : null],
    ['In this state', since != null ? dur(since) : null],
    ['Round', t?.round ? `${t.round} of ${t.maxRounds}${t.version > 1 ? ` (plan v${t.version})` : ''}` : null],
    ['Attempts', t && a.role === 'coder' ? t.attempts : null], ['Model', model],
    ['Live call', MODE === 'live' && t && t.busyRole === a.role && t.activity ? `${plural(t.activity.steps ?? 0, 'tool call')}${t.activity.last ? ` · ${t.activity.last.text}` : ''}` : null],
    ['Task cost', t?.cost ? money(t.cost) : null],
  ]));
  const btn = linkTo(following === id ? 'Stop following' : 'Follow this character', () => { following = following === id ? null : id; renderInspector(); kick(); });
  body.append(btn);
  if (t) {
    const mine = t.talk.filter((m) => whoOf(m) === (a.role === 'mechanic' ? 'triage' : a.role)).slice(-4);
    if (mine.length) { body.append(el('h4', null, 'Recent messages')); const ul = el('ul'); for (const m of mine) ul.append(el('li', null, `${hm(Date.parse(m.ts))} ${describe(m).text}${describe(m).detail ? `: ${describe(m).detail.slice(0, 220)}` : ''}`)); body.append(ul); }
    if (t.findings.length && (a.role === 'coder' || a.role === 'driver')) { body.append(el('h4', null, 'Open findings')); const ul = el('ul'); for (const f of t.findings) ul.append(el('li', null, `[${f.source}] ${f.problem}`)); body.append(ul); }
  }
}

function inspectPlace(body, id) {
  const place = PLACES[id];
  body.append(el('h3', null, place.name), el('div', 'sub', place.stage));
  if (!state) return;
  const here = [...sim.actors.values()].filter((a) => !a.leaving && (a.slot?.key ?? '').startsWith(`${id}.`));
  const stages = BUILDING_STAGES[id] ?? [];
  const active = state.order.filter((tid) => stages.includes(state.tasks[tid].stage));
  const queue = state.order.filter((tid) => (BUILDING_QUEUE[id] ?? []).includes(state.tasks[tid].stage));
  const list = (title, ids, extra) => {
    body.append(el('h4', null, title));
    if (!ids.length) { body.append(el('div', 'muted', 'None')); return; }
    const ul = el('ul');
    for (const tid of ids) { const li = el('li'); li.append(taskLink(tid), document.createTextNode(` · ${extra ? extra(state.tasks[tid]) : STAGES[state.tasks[tid].stage].label}`)); ul.append(li); }
    body.append(ul);
  };
  if (id === 'park') list('Finished tasks', state.order.filter((tid) => FINISHED.has(state.tasks[tid].state) || state.tasks[tid].stage === 'rehearsed'));
  else if (id === 'plaza') list('Waiting for dependencies', state.order.filter((tid) => state.tasks[tid].stage === 'waiting_deps'), (t) => `after ${t.blockedBy.join(', ')}`);
  else if (id === 'cafe') body.append(el('div', 'hint', 'Characters here have nothing to do right now: their task is with someone else, or finished. That is waiting, not a stopped agent.'));
  else { list('Tasks at this stage', active); list('Waiting to come here', queue); }
  if (id === 'checks') {
    const failing = state.order.filter((tid) => state.tasks[tid].lastChecks?.failed?.length && state.tasks[tid].stage === 'coding');
    if (failing.length) list('Last checks failed', failing, (t) => t.lastChecks.failed.map((f) => `${f.id} (exit ${f.code})`).join(', '));
  }
  if (id === 'review') {
    const rejected = state.order.filter((tid) => state.tasks[tid].reviewRejections);
    if (rejected.length) list('Changes requested so far', rejected, (t) => `${plural(t.reviewRejections, 'round')} of ${t.reviewRounds}`);
  }
  if (here.length) { body.append(el('h4', null, 'Here now')); const ul = el('ul'); for (const a of here) { const li = el('li'); li.append(linkTo(a.name, () => selectActor(a.id))); ul.append(li); } body.append(ul); }
}

function inspectTask(body, id) {
  const t = state.tasks[id];
  if (!t) { body.append(el('div', 'muted', 'No such task in this run.')); return; }
  body.append(el('h3', null, `${tag(t)} ${t.title}`), el('div', 'sub', `${t.id}${t.issue ? ` · issue #${t.issue}` : ''} · batch ${t.batch}`));
  body.append(el('div', 'hint', STAGES[t.stage]?.label ?? t.stage));
  const deps = el('span');
  t.deps.forEach((d, i) => { if (i) deps.append(document.createTextNode(', ')); deps.append(taskLink(d), document.createTextNode(` (${STAGES[state.tasks[d]?.stage]?.label ?? 'unknown'})`)); });
  const lc = t.lastChecks;
  body.append(dl([
    ['Status event', t.state], ['Driver phase', t.phase], ['Depends on', t.deps.length ? deps : 'nothing'],
    ['Round', t.round ? `${t.round} of ${t.maxRounds}` : null], ['Plan version', t.version > 1 ? `v${t.version} (replanned ${plural(t.replans, 'time')})` : 'v1'],
    ['Reviews', t.reviewRounds ? `${t.reviewRounds} (${t.reviewRejections} asked for changes)` : null],
    ['Last checks', lc ? `${lc.passed.length} passed${lc.failed.length ? `, failed: ${lc.failed.map((f) => `${f.id} (exit ${f.code})`).join(', ')}` : ''}` : null],
    ['Models', t.models?.coder ? `coder ${t.models.coder} → reviewer ${t.models.reviewer}` : null],
    ['Delivery', t.stage === 'merged' ? 'merged' : t.pr ? `PR #${t.pr}` : state.delivery === 'github' ? 'GitHub PR after approval' : 'local merge by the boss'],
    ['Restarts', t.restarts || null], ['Cost', t.cost ? money(t.cost) : null], ['Head', t.head],
  ]));
  if (t.brief) { body.append(el('h4', null, 'Contract')); body.append(el('div', null, t.brief)); }
  body.append(el('h4', null, 'Crew'));
  const ul = el('ul');
  for (const a of sim.actors.values()) if (a.task === id) { const li = el('li'); li.append(linkTo(a.name, () => selectActor(a.id)), document.createTextNode(` · ${a.intent?.hint ?? ''}`)); ul.append(li); }
  body.append(ul);
  body.append(el('h4', null, 'History'));
  const hist = el('ul');
  for (const m of t.talk.slice(-12)) { const d = describe(m); hist.append(el('li', null, `${hm(Date.parse(m.ts))} ${nameOfWho(whoOf(m))}: ${d.text}`)); }
  body.append(hist);
  if (t.talk.length > 12) body.append(linkTo('Show the full history in the activity panel', () => { $('f-task').value = id; renderLog(); }));
}

// ---- Activity panel: the original messages, filterable ---------------------------------------------------------------
const WHO_NAMES = { boss: 'Boss', orchestrator: 'Orchestrator', driver: 'Driver', coder: 'Coder', reviewer: 'Reviewer', checks: 'Checks', triage: 'Triage' };
const nameOfWho = (w) => WHO_NAMES[w] ?? w;
function whoOf(m) {
  if (m.type === 'round') return m.step === 'reviewer' ? 'reviewer' : 'coder';
  if (m.type === 'checks') return 'checks';
  if (m.type === 'triage') return 'triage';
  return m.by in WHO_NAMES ? m.by : 'driver';
}
const KIND = { round: 'work', checks: 'checks', triage: 'problems', help: 'problems', escalate: 'problems', blocked: 'problems', needs_replan: 'problems', abandoned: 'problems' };
// One event, worded deterministically from its fields; `detail` is the agent's own text.
function describe(m) {
  const reason = m.reason ?? '';
  switch (m.type) {
    case 'orchestrator_started': return { text: `Batch ${m.batch} started` };
    case 'batch_done': return { text: `Batch ${m.batch} finished`, tone: 'good', detail: m.tasks };
    case 'driver_launched': return { text: m.reason === 'start' ? 'Driver launched' : `Driver relaunched (${m.reason})` };
    case 'driver_restarted': return { text: 'Driver restarted', detail: [m.why, reason].filter(Boolean).join(': ') };
    case 'round':
      if (m.step === 'coder') return { text: `Round ${m.round}: ${m.status === 'implemented' ? 'implemented' : (m.status ?? '').replace(/_/g, ' ')}`, tone: m.status && m.status !== 'implemented' ? 'warn' : null, detail: m.summary || reason };
      if (m.verdict === 'approve') return { text: `Round ${m.round}: approved`, tone: 'good', detail: m.review?.notes ? `${plural(m.review.notes, 'non-blocking note')}` : '' };
      return { text: `Round ${m.round}: ${m.verdict === 'needs_replan' ? 'needs a new plan' : `changes requested${m.open ? ` (${m.open} open)` : ''}`}`, tone: 'warn',
        detail: [...(m.review?.blocking ?? []).map((f) => `[${f.severity}] ${f.file ? `${f.file}${f.line ? `:${f.line}` : ''} — ` : ''}${f.problem}`), ...(m.review?.failed_acs ?? []).map((x) => `acceptance ${x}`), reason].filter(Boolean).join('\n') };
    case 'checks': {
      const total = (m.passed?.length ?? 0) + (m.failed?.length ?? 0);
      return m.failed?.length ? { text: `✗ ${m.failed.length} of ${total} checks failed`, tone: 'bad', detail: m.failed.map((f) => `${f.id} exited ${f.code}`).join(', ') } : { text: `✓ all ${total} checks passed`, tone: 'good', detail: (m.passed ?? []).join(', ') };
    }
    case 'triage': return { text: `Triage: ${m.action ?? 'done'}`, tone: m.action === 'retry' ? null : 'warn', detail: [m.why, reason].filter(Boolean).join(' → ') };
    case 'ready_to_merge': return { text: m.dry_run ? 'Rehearsal approved' : `Ready to merge${m.pr ? `: PR #${m.pr}` : ''}`, tone: 'good', detail: [m.rounds ? `approved in ${plural(m.rounds, 'round')}` : '', m.cost_usd != null ? money(m.cost_usd) : ''].filter(Boolean).join(' · ') };
    case 'merged': return { text: 'Merged', tone: 'good' };
    case 'needs_human': return { text: 'Merged; a person must verify an acceptance criterion', tone: 'good' };
    default: return { text: (STAGES[m.type]?.label ?? m.type.replace(/_/g, ' ')), tone: ['blocked', 'abandoned'].includes(m.type) ? 'bad' : KIND[m.type] ? 'warn' : null, detail: reason };
  }
}
let freshLog = new Set();
let logSig = '';
function renderLog() {
  const list = $('activity-body');
  const ft = $('f-task'); const fa = $('f-agent'); const fk = $('f-type');
  const tasksSig = state ? state.order.join(',') : '';
  if (ft.dataset.sig !== tasksSig) {
    const keep = ft.value;
    ft.replaceChildren(new Option('All tasks', ''), ...(state ? state.order.map((id) => new Option(`${tag(state.tasks[id])} ${state.tasks[id].title}`, id)) : []));
    ft.value = keep;
    ft.dataset.sig = tasksSig;
  }
  const events = state?.events ?? [];
  const shown = events.filter((m) => (!ft.value || m.task === ft.value) && (!fa.value || whoOf(m) === fa.value)
    && (!fk.value || (fk.value === 'status' ? STAGES[m.type] || ['retry', 'replanned', 'rebase_needed'].includes(m.type) : (KIND[m.type] ?? '') === fk.value)));
  const sig = `${shown.length}|${shown.at(-1)?.ts}|${ft.value}|${fa.value}|${fk.value}`;
  if (sig === logSig) return;
  logSig = sig;
  const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
  list.replaceChildren();
  for (const m of shown.slice(-400)) {
    const d = describe(m);
    const who = whoOf(m);
    const li = el('li', freshLog.has(`${m.task}|${m.ts}|${m.type}`) ? 'fresh' : null);
    li.append(el('span', 't', hm(Date.parse(m.ts))), el('span', `who ${who}`, nameOfWho(who)));
    li.append(m.task ? linkTo(state.tasks[m.task] ? tag(state.tasks[m.task]) : m.task, () => selectTask(m.task)) : el('span', 'muted', m.batch ?? ''));
    li.lastChild.className = m.task ? 'task' : 'muted';
    const what = el('span', `what ${d.tone ?? ''}`);
    if (d.detail) { const det = el('details'); det.append(el('summary', null, d.text), el('div', null, d.detail)); what.append(det); } else what.textContent = d.text;
    li.append(what);
    list.append(li);
  }
  $('activity-count').textContent = `${shown.length} of ${plural(events.length, 'event')}`;
  if (atBottom) list.scrollTop = list.scrollHeight;
}
for (const id of ['f-task', 'f-agent', 'f-type']) $(id).onchange = renderLog;

// ---- Replay bar, settings, collapsing ----------------------------------------------------------------------------------
function renderReplayBar() {
  $('play').textContent = replay.playing ? '❚❚' : '▶';
  $('play').setAttribute('aria-label', replay.playing ? 'Pause' : 'Play');
}
let lastClockText = '';
function renderReplayClock() {
  const pos = replay.end > replay.start ? (replay.at - replay.start) / (replay.end - replay.start) : 0;
  if (document.activeElement !== $('scrub')) $('scrub').value = String(Math.round(pos * 1000));
  const text = `${dur(replay.at - replay.start)} / ${dur(replay.end - replay.start)}`;
  if (text !== lastClockText) { $('clock').textContent = text; lastClockText = text; renderTop(); }
}
$('play').onclick = () => { if (replay.at >= replay.end) seek(replay.start); replay.playing = !replay.playing; renderReplayBar(); kick(); };
$('restart').onclick = () => { seek(replay.start); replay.playing = true; renderReplayBar(); kick(); };
$('scrub').oninput = (e) => { seek(replay.start + (Number(e.target.value) / 1000) * (replay.end - replay.start)); kick(); };
$('speed').onchange = (e) => { replay.speed = Number(e.target.value); store('crew-city-speed', String(replay.speed)); };

$('settings').onclick = () => { const p = $('settings-panel'); p.hidden = !p.hidden; $('settings').setAttribute('aria-expanded', String(!p.hidden)); };
document.addEventListener('click', (e) => { if (!e.target.closest('.menu')) { $('settings-panel').hidden = true; $('settings').setAttribute('aria-expanded', 'false'); } });
$('opt-labels').checked = opts.labels;
$('opt-tags').checked = opts.tags;
$('opt-motion').checked = opts.reduced;
$('opt-labels').onchange = (e) => { opts.labels = e.target.checked; store('crew-city-labels', e.target.checked ? '1' : '0'); kick(); };
$('opt-tags').onchange = (e) => { opts.tags = e.target.checked; store('crew-city-tags', e.target.checked ? '1' : '0'); kick(); };
$('opt-motion').onchange = (e) => { opts.reduced = e.target.checked; sim.reducedMotion = opts.reduced; store('crew-city-motion', e.target.checked ? '1' : '0'); if (state) apply(state, { instant: true }); kick(); };
reducedQuery.addEventListener('change', (e) => { if (store('crew-city-motion') !== '1') { opts.reduced = e.matches; sim.reducedMotion = e.matches; kick(); } });

$('side-toggle').onclick = () => {
  const closed = $('layout').classList.toggle('side-closed');
  $('side-toggle').setAttribute('aria-expanded', String(!closed));
  store('crew-city-side', closed ? '0' : '1');
  requestAnimationFrame(() => renderer.resize());
};
if (store('crew-city-side') === '0') { $('layout').classList.add('side-closed'); $('side-toggle').setAttribute('aria-expanded', 'false'); }
$('activity-toggle').onclick = () => {
  const closed = $('activity').classList.toggle('closed');
  $('activity-toggle').setAttribute('aria-expanded', String(!closed));
  $('activity-toggle').textContent = `${closed ? '▸' : '▾'} Activity`;
  store('crew-city-activity', closed ? '0' : '1');
  requestAnimationFrame(() => renderer.resize());
};
if (store('crew-city-activity') === '0') $('activity-toggle').click();

// Information banners fade after a while (the DEMO/REPLAY badge and the status pill stay); warnings stay up.
let bannerTimer = null;
function showBanner(text, kind = '') {
  const b = $('banner'); b.textContent = text; b.className = `banner ${kind}`; b.hidden = false;
  clearTimeout(bannerTimer);
  if (kind === 'info') bannerTimer = setTimeout(() => { if (b.textContent === text) b.hidden = true; }, 8000);
}
function hideBanner() { if (MODE === 'live') $('banner').hidden = true; }

// The logo: the crew's hat, in pixels.
(() => {
  const c = $('logo').getContext('2d');
  const px = (x, y, w, h, col) => { c.fillStyle = col; c.fillRect(x, y, w, h); };
  px(0, 8, 18, 2, '#5a3790'); px(1, 7, 16, 1, '#7a4fb0'); px(4, 2, 10, 5, '#8a5cc6'); px(5, 1, 8, 1, '#8a5cc6'); px(4, 5, 10, 1, '#ffd85a'); px(11, 2, 3, 3, '#6a40a0');
})();

// A benchmark readout for development: ?bench shows frame costs.
if (params.has('bench')) setInterval(() => {
  const s = [...frameMs].sort((a, b) => a - b);
  console.log(`[city] frames: median ${s[Math.floor(s.length / 2)]?.toFixed(2)} ms, p95 ${s[Math.floor(s.length * 0.95)]?.toFixed(2)} ms, actors ${sim.actors.size}`);
  window.__cityBench = { median: s[Math.floor(s.length / 2)], p95: s[Math.floor(s.length * 0.95)], actors: sim.actors.size, frames: s.length };
}, 2000);
// For the browser tests: read-only handles on the page's state.
window.__city = { get state() { return state; }, sim, renderer, select, selectTask, seek: (t) => seek(t), get replay() { return replay; }, get stale() { return stale; } };

// ---- Start ------------------------------------------------------------------------------------------------------------
renderer.resize();
if (MODE === 'live') {
  $('view-city').href = location.search || '/';
  connectLive();
} else loadReplay();
requestAnimationFrame(loop);

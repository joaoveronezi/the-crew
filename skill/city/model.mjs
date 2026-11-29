// The city's authoritative view of a run. It turns the dashboard server's snapshot (built from events.jsonl, the
// drivers' status files and the contracts) into one stage per task, the run's status, progress and alerts.
// It also rebuilds a snapshot at any moment of a recorded run from its events alone, which drives replay and the demo.
// Pure functions: no DOM, no clock unless passed in.

// Status events and the sets below mirror lib.mjs (the dashboard serves the page without importing the runtime).
export const STATUS = new Set(['help', 'ready_to_merge', 'needs_replan', 'blocked', 'escalate', 'abandoned', 'merged',
  'needs_human', 'retry', 'replanned', 'rebase_needed']);
export const RUNNABLE = new Set(['none', 'retry', 'replanned', 'rebase_needed']);
export const FINISHED = new Set(['merged', 'needs_human', 'abandoned', 'blocked']);
export const DONE_FOR_DEPENDANTS = new Set(['merged', 'needs_human']);
export const HUNG_AFTER_MS = 5 * 60_000; // the orchestrator's own threshold for a hung driver

// Every stage a task can be in, as the city shows it. `who` is who the task waits on, when it waits on someone.
export const STAGES = {
  waiting_deps: { label: 'Waiting for dependencies', tone: 'gray' },
  queued: { label: 'Queued: the orchestrator launches it when a slot is free', tone: 'gray' },
  preparing: { label: 'Setting up its worktree', tone: 'blue' },
  coding: { label: 'Coding', tone: 'blue' },
  checking: { label: 'Running checks', tone: 'blue' },
  reviewing: { label: 'In review', tone: 'blue' },
  syncing: { label: 'Syncing with the base branch', tone: 'blue' },
  publishing: { label: 'Pushing and opening the PR', tone: 'blue' },
  ci: { label: 'Waiting for CI', tone: 'blue' },
  reporting: { label: 'Writing the hand-off report', tone: 'blue' },
  paused: { label: 'Paused: driver not running', tone: 'gray' },
  ready_to_merge: { label: 'Ready to merge: the boss decides', tone: 'amber', who: 'boss' },
  awaiting_merge: { label: 'PR ready: waits for your merge', tone: 'amber', who: 'user' },
  rehearsed: { label: 'Rehearsal finished (never merged)', tone: 'green' },
  needs_replan: { label: 'Needs a new plan', tone: 'amber', who: 'boss' },
  escalate: { label: 'Escalated to the boss', tone: 'amber', who: 'boss' },
  help: { label: 'Environment problem: triage', tone: 'amber', who: 'triage' },
  blocked: { label: 'Blocked: needs a person', tone: 'red', who: 'user' },
  abandoned: { label: 'Abandoned', tone: 'red' },
  merged: { label: 'Merged', tone: 'green' },
  needs_human: { label: 'Merged: a person must verify', tone: 'green', who: 'user' },
};
const PHASE_STAGE = { prepare: 'preparing', code: 'coding', verify: 'checking', review: 'reviewing', sync: 'syncing', publish: 'publishing', ci: 'ci', handoff: 'reporting' };
export const ACTIVE_STAGES = new Set(Object.values(PHASE_STAGE));

const ms = (iso) => (iso ? Date.parse(iso) : NaN);

// One task's stage. Status events win (they are the state machine); between them the driver's phase says where the
// work is, and a runnable task with no live driver is paused or not started yet.
export function stageOf(t, states, delivery = 'local', dryRun = false) {
  const s = t.state ?? 'none';
  if (s === 'ready_to_merge') return dryRun || t.dry_run ? 'rehearsed' : delivery === 'github' ? 'awaiting_merge' : 'ready_to_merge';
  if (!RUNNABLE.has(s)) return s in STAGES ? s : 'paused';
  const started = t.phase != null || t.driver != null || (t.talk ?? []).some((m) => m.type === 'driver_launched');
  if (!started) return blockers(t, states).length ? 'waiting_deps' : 'queued';
  // Retried, replanned or rebased: the orchestrator relaunches it on its next check with a free slot.
  if (!t.driver?.alive) return s === 'none' ? 'paused' : 'queued';
  return PHASE_STAGE[t.phase] ?? 'paused';
}
export const blockers = (t, states) => (t.depends_on ?? []).filter((d) => !DONE_FOR_DEPENDANTS.has(states[d]));

// The snapshot → the city's state. `now` decides staleness of heartbeats and the elapsed clock.
export function normalize(snap, { now = Date.now(), replay = false } = {}) {
  if (!snap || snap.error) return null;
  const delivery = snap.delivery ?? (snap.github ? 'github' : 'local');
  const all = (snap.batches ?? []).flatMap((b) => (b.tasks ?? []).map((t) => ({ t, b })));
  const states = Object.fromEntries(all.map(({ t }) => [t.id, t.state ?? 'none']));
  const tasks = {};
  const order = [];
  for (const { t, b } of all) {
    const stage = stageOf(t, states, delivery, b.dry_run);
    const talk = t.talk ?? [];
    const lastChecks = [...talk].reverse().find((m) => m.type === 'checks') ?? null;
    const lastReview = [...talk].reverse().find((m) => m.type === 'round' && m.step === 'reviewer') ?? null;
    const lastCoder = [...talk].reverse().find((m) => m.type === 'round' && m.step === 'coder') ?? null;
    const checkStep = t.step?.text?.match(/^check (\S+?):/)?.[1] ?? null;
    const busyRole = t.child && t.activity && !t.activity.done ? t.activity.role : null;
    const heartbeatAge = t.heartbeat ? now - ms(t.heartbeat) : null;
    tasks[t.id] = {
      id: t.id, title: t.title ?? t.id, issue: t.issue ?? null, batch: b.name, dryRun: !!b.dry_run,
      deps: t.depends_on ?? [], blockedBy: blockers(t, states), state: states[t.id], stage, phase: t.phase ?? null,
      round: t.round ?? null, maxRounds: t.max_rounds ?? 3, attempts: t.attempts ?? 0, replans: t.replans ?? 0, version: t.version ?? 1,
      models: t.models ?? {}, cost: t.cost ?? 0, pr: t.pr ?? null, head: t.head ?? null, brief: t.brief ?? null,
      alive: !!t.driver?.alive, busyRole, checkRunning: stage === 'checking' ? checkStep : null,
      checks: t.checks ?? [], findings: t.findings ?? [], activity: t.activity ?? null, step: t.step ?? null,
      lastChecks: lastChecks ? { passed: lastChecks.passed ?? [], failed: lastChecks.failed ?? [], round: lastChecks.round } : null,
      lastVerdict: lastReview?.verdict ?? null, lastCoderStatus: lastCoder?.status ?? null,
      // Rounds whose review asked for changes: the coder ⇄ reviewer loop so far.
      reviewRounds: talk.filter((m) => m.type === 'round' && m.step === 'reviewer').length,
      reviewRejections: talk.filter((m) => m.type === 'round' && m.step === 'reviewer' && m.verdict !== 'approve').length,
      checkFailures: talk.filter((m) => m.type === 'checks' && m.failed?.length).length,
      restarts: t.restarts ?? 0, triages: t.triages ?? 0,
      hung: !replay && !!t.driver?.alive && heartbeatAge != null && heartbeatAge > HUNG_AFTER_MS,
      since: lastTs(talk), talk,
    };
    order.push(t.id);
  }
  const batches = (snap.batches ?? []).map((b) => {
    const ids = (b.tasks ?? []).map((t) => t.id);
    const done = ids.length > 0 && ids.every((id) => FINISHED.has(states[id]) || (b.dry_run && states[id] === 'ready_to_merge'));
    const ran = (snap.talk ?? []).some((m) => m.batch === b.name && m.type === 'orchestrator_started');
    return { name: b.name, tasks: ids, dryRun: !!b.dry_run, maxParallel: b.max_parallel ?? 2,
      orchestrator: b.orchestrator?.alive ? 'running' : done ? 'done' : ran || b.orchestrator ? 'stopped' : 'none' };
  });

  const list = order.map((id) => tasks[id]);
  const count = (pred) => list.filter(pred).length;
  const finished = count((t) => FINISHED.has(t.state) || t.stage === 'rehearsed');
  const running = batches.some((b) => b.orchestrator === 'running') || list.some((t) => t.alive);
  const alerts = list.filter((t) => STAGES[t.stage]?.who && STAGES[t.stage].who !== 'triage').map((t) => ({ task: t.id, who: STAGES[t.stage].who, stage: t.stage }));
  const everything = [...list.flatMap((t) => t.talk.map((m) => ({ ...m, task: t.id }))), ...(snap.talk ?? []).map((m) => ({ ...m, task: null }))];
  const first = everything.reduce((a, m) => Math.min(a, ms(m.ts)), Infinity);
  const last = everything.reduce((a, m) => Math.max(a, ms(m.ts)), -Infinity);
  let status;
  if (!list.length) status = 'idle';
  else if (finished === list.length) status = 'finished';
  else if (running) status = 'running';
  else if (alerts.length) status = 'waiting';
  else if (!everything.length) status = 'planning';
  else status = 'stopped';

  return {
    run: snap.run, delivery, replay, status, tasks, order, batches, alerts, cost: snap.cost ?? list.reduce((s, t) => s + t.cost, 0),
    progress: {
      total: list.length, finished, merged: count((t) => DONE_FOR_DEPENDANTS.has(t.state)),
      active: count((t) => ACTIVE_STAGES.has(t.stage)), waiting: count((t) => ['waiting_deps', 'queued'].includes(t.stage)),
      boss: alerts.filter((a) => a.who === 'boss').length, user: alerts.filter((a) => a.who === 'user').length,
      failed: count((t) => ['blocked', 'abandoned'].includes(t.stage)),
    },
    agents: count((t) => t.busyRole) + batches.filter((b) => b.orchestrator === 'running').length + count((t) => t.alive),
    started: Number.isFinite(first) ? first : null,
    lastEvent: Number.isFinite(last) ? last : null,
    elapsed: Number.isFinite(first) ? Math.max(0, (status === 'running' ? now : last) - first) : 0,
    runTalk: snap.talk ?? [],
    events: everything.sort((a, b) => a.ts.localeCompare(b.ts)),
  };
}
const lastTs = (talk) => (talk.length ? talk[talk.length - 1].ts : null);

// Events not seen before, oldest first; marks them seen. A key is the event's task, time, type and its position
// among identical ones, so a snapshot that arrives twice (a reconnect, a refresh) yields nothing new.
export function freshEvents(state, seen) {
  const n = new Map();
  const out = [];
  for (const e of state?.events ?? []) {
    const base = `${e.task ?? `run:${e.batch}`}|${e.ts}|${e.type}`;
    const i = n.get(base) ?? 0;
    n.set(base, i + 1);
    const key = `${base}|${i}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(e);
  }
  return out;
}

// ---- Replay -------------------------------------------------------------------------------------------------------
// A recorded run only has its events, so the phase between them is inferred: the driver loop's order is fixed
// (prepare → code → verify → review → sync → hand-off), and every hand-over in it emits an event.
const PREPARE_MS = 6_000; // setup has no event of its own; show it briefly after a first launch
const SYNC_MS = 5_000; // a sync with nothing new merges instantly; show it briefly before the report

export function inferPhase(talk, t, delivery = 'local') {
  let phase = null;
  let approved = false;
  let since = null;
  const set = (p, ts) => { phase = p; since = ms(ts); };
  for (const m of talk) {
    switch (m.type) {
      case 'driver_launched':
        if (m.reason === 'rebase_needed') set('sync', m.ts);
        else if (m.reason === 'replanned') { approved = false; set('code', m.ts); } else if (!phase) set('prepare', m.ts);
        break;
      case 'round':
        if (m.step === 'coder') set(m.status === 'needs_replan' ? 'code' : 'verify', m.ts);
        else if (m.verdict === 'approve') { approved = true; set('sync', m.ts); } else if (m.verdict !== 'needs_replan') { approved = false; set('code', m.ts); }
        break;
      case 'checks':
        set(m.failed?.length ? 'code' : approved ? 'handoff' : 'review', m.ts);
        break;
      case 'replanned': approved = false; set('code', m.ts); break;
      case 'rebase_needed': set('sync', m.ts); break;
      case 'ready_to_merge': set('handoff', m.ts); break;
      default:
    }
  }
  if (phase === 'prepare' && t - since > PREPARE_MS) return 'code';
  if (phase === 'sync' && approved && t - since > SYNC_MS) return delivery === 'github' ? 'ci' : 'handoff';
  return phase;
}

// The run's first and last moment, padded so a replay opens on the boss planning and ends after the last event.
export function timeline(full) {
  const all = [...(full.talk ?? []), ...(full.batches ?? []).flatMap((b) => (b.tasks ?? []).flatMap((t) => t.talk ?? []))].map((m) => ms(m.ts)).filter(Number.isFinite);
  if (!all.length) return { start: 0, end: 0 };
  return { start: Math.min(...all) - 4_000, end: Math.max(...all) + 10_000 };
}

// The snapshot as it was at time t, rebuilt from the full snapshot's events only.
export function replayAt(full, t) {
  const delivery = full.delivery ?? (full.github ? 'github' : 'local');
  const upTo = (talk) => (talk ?? []).filter((m) => ms(m.ts) <= t);
  const runTalk = upTo(full.talk);
  const batches = (full.batches ?? []).map((b) => {
    const started = runTalk.some((m) => m.batch === b.name && m.type === 'orchestrator_started');
    const done = runTalk.some((m) => m.batch === b.name && m.type === 'batch_done');
    const tasks = (b.tasks ?? []).map((task) => {
      const talk = upTo(task.talk);
      let state = 'none';
      let version = 1;
      let lastStatus = -1;
      let lastLaunch = -1;
      talk.forEach((m, i) => {
        if (STATUS.has(m.type)) { state = m.type; lastStatus = i; }
        if (m.type === 'replanned') version += 1;
        if (m.type === 'driver_launched') lastLaunch = i;
      });
      const launched = lastLaunch >= 0;
      const phase = launched ? inferPhase(talk, t, delivery) : null;
      // A driver runs from its launch until it hands the task off with a status event.
      const alive = launched && RUNNABLE.has(state) && lastLaunch > lastStatus;
      const role = alive && phase === 'code' ? 'coder' : alive && phase === 'review' ? 'reviewer' : null;
      const lastChecks = [...talk].reverse().find((m) => m.type === 'checks');
      const lastRound = [...talk].reverse().find((m) => m.type === 'round');
      const handoff = [...talk].reverse().find((m) => m.type === 'ready_to_merge');
      return {
        ...task, talk, state, phase, version, round: lastRound?.round ?? (launched ? 1 : null),
        attempts: talk.filter((m) => m.type === 'round' && m.step === 'coder').length,
        replans: version - 1, driver: launched ? { alive } : null, child: !!role,
        activity: role ? { role, done: false, steps: 0, round: lastRound?.round ?? 1 } : null,
        step: alive && phase === 'verify' ? { at: new Date(t).toISOString(), text: 'check gates: replayed' } : null,
        checks: lastChecks ? [...(lastChecks.passed ?? []).map((id) => ({ id, ok: true })), ...(lastChecks.failed ?? []).map((f) => ({ id: f.id, ok: false }))] : [],
        cost: handoff?.cost_usd ?? 0, heartbeat: null, pr: handoff?.pr ?? null,
      };
    });
    return { ...b, orchestrator: started ? { alive: !done } : null, tasks };
  });
  const cost = batches.flatMap((b) => b.tasks).reduce((s, x) => s + (x.cost ?? 0), 0);
  return { ...full, talk: runTalk, batches, cost, waiting: [] };
}

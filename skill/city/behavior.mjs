// Visual behavior: who is in the city and what each of them should be doing, derived only from the city state
// (model.mjs). It knows places by name (world.mjs spots) and never touches sprites, paths or time.
//
// The cast mirrors the crew's real processes:
//   boss          your Claude Code session (one per run)
//   orchestrator  one per batch (orchestrator.mjs)
//   driver        one per task (driver.mjs): the courier that carries the task's package between stages
//   coder         one per task (claude -p, resumed across rounds)
//   reviewer      one per task (a fresh claude -p each round; one character so it is easy to follow)
//   mechanic      triage (claude -p), only while a task is in `help`
// Checks are not a character: they are machines in the Checks Factory, run by the driver.
import { DONE_FOR_DEPENDANTS, FINISHED, STAGES } from './model.mjs';

export const ROLES = {
  boss: { name: 'Boss', what: 'Your Claude Code session: plans contracts, replans, decides merges' },
  orchestrator: { name: 'Orchestrator', what: 'orchestrator.mjs, one per batch: schedules tasks, restarts drivers, calls triage' },
  driver: { name: 'Driver', what: 'driver.mjs, one per task: routes the work between coder, checks and reviewer' },
  coder: { name: 'Coder', what: 'claude -p, sandboxed: implements the contract and fixes findings' },
  reviewer: { name: 'Reviewer', what: 'claude -p, sandboxed and read-only: reviews the diff against the contract' },
  mechanic: { name: 'Triage', what: 'claude -p: diagnoses and repairs a broken environment' },
};

// How many finished tasks keep their crew in the park; older ones go home so big runs stay readable.
export const FINISHED_CREWS_SHOWN = 6;
const LATE = new Set(['syncing', 'publishing', 'ci', 'reporting', 'ready_to_merge', 'awaiting_merge', 'rehearsed', 'merged', 'needs_human']);

export const tag = (t) => (t.issue != null && t.issue !== '' ? `#${t.issue}` : t.id);

// Every character that should be on the map now.
export function cast(state) {
  if (!state) return [];
  const out = [{ id: 'boss', role: 'boss', name: 'Boss' }];
  for (const b of state.batches) {
    if (b.orchestrator !== 'none') out.push({ id: `orchestrator:${b.name}`, role: 'orchestrator', batch: b.name, name: `Orchestrator · ${b.name}` });
  }
  const finishedOrder = state.order.filter((id) => FINISHED.has(state.tasks[id].state) || state.tasks[id].stage === 'rehearsed')
    .sort((a, b) => (state.tasks[b].since ?? '').localeCompare(state.tasks[a].since ?? ''));
  const gone = new Set(finishedOrder.slice(FINISHED_CREWS_SHOWN));
  for (const id of state.order) {
    const t = state.tasks[id];
    if (gone.has(id)) continue;
    const label = tag(t);
    out.push({ id: `driver:${id}`, role: 'driver', task: id, name: `Driver · ${label}` });
    const started = t.phase != null || t.talk.some((m) => m.type === 'driver_launched');
    if (started) out.push({ id: `coder:${id}`, role: 'coder', task: id, name: `Coder · ${label}` });
    if (t.reviewRounds > 0 || t.stage === 'reviewing' || (started && LATE.has(t.stage))) out.push({ id: `reviewer:${id}`, role: 'reviewer', task: id, name: `Reviewer · ${label}` });
    if (t.stage === 'help') out.push({ id: `mechanic:${id}`, role: 'mechanic', task: id, name: `Triage · ${label}` });
  }
  return out;
}

// The package that stands for a task's change: how it looks right now.
export function packageTone(t) {
  if (t.stage === 'awaiting_merge') return 'sealed';
  if (LATE.has(t.stage)) return 'approved';
  if (['needs_replan', 'escalate', 'blocked'].includes(t.stage)) return 'rejected';
  if (t.stage === 'coding' && (t.lastVerdict && t.lastVerdict !== 'approve' || t.lastChecks?.failed?.length)) return 'rejected';
  return 'plain';
}

// Where a stage keeps its driver, and what the driver does there.
const DRIVER = {
  waiting_deps: (t) => ({ spot: 'plaza.bench', activity: 'wait', icon: 'clock', hint: `Waiting for ${t.blockedBy.join(', ')} to be merged` }),
  queued: () => ({ spot: 'ops.queue', activity: 'wait', icon: 'clock', hint: 'Waiting for a free slot in its batch' }),
  preparing: () => ({ spot: 'code.wait', activity: 'operate', icon: 'wrench', hint: 'Creating the worktree and running setup' }),
  coding: () => ({ spot: 'code.wait', activity: 'wait', drop: 'coder', hint: 'Handed the work to the coder and waits for it' }),
  checking: (t) => ({ spot: 'checks.operator', activity: 'operate', icon: 'gear', drop: 'lane', hint: t.checkRunning ? `Running check ${t.checkRunning}` : 'Running the checks and gates' }),
  reviewing: () => ({ spot: 'review.wait', activity: 'wait', drop: 'reviewer', hint: 'Waiting for the reviewer' }),
  syncing: () => ({ spot: 'ship.counter', activity: 'operate', icon: 'sync', hint: 'Merging the base branch in; checks run again after' }),
  publishing: () => ({ spot: 'ship.counter', activity: 'operate', icon: 'upload', hint: 'Pushing the branch and opening the PR' }),
  ci: () => ({ spot: 'ship.counter', activity: 'wait', icon: 'gear', hint: 'Waiting for CI on the PR' }),
  reporting: () => ({ spot: 'hq.visitor', activity: 'read', icon: 'doc', hint: 'Writing the hand-off report' }),
  ready_to_merge: () => ({ spot: 'hq.visitor', activity: 'wait', drop: 'boss', hint: 'Handed off: the boss checks eligibility and decides' }),
  awaiting_merge: (t) => ({ spot: 'ship.counter', activity: 'wait', icon: 'lock', drop: 'outbox', hint: `PR${t.pr ? ` #${t.pr}` : ''} is ready and waits for you to ask for the merge` }),
  rehearsed: () => ({ spot: 'park.stand', activity: 'rest', icon: 'check', hint: 'Rehearsal done: approved, never merged' }),
  needs_replan: () => ({ spot: 'hq.visitor', activity: 'frustrated', icon: 'alert', drop: 'drafting', urgent: true, hint: 'The contract can’t produce a correct change: the boss rewrites it' }),
  escalate: () => ({ spot: 'hq.visitor', activity: 'frustrated', icon: 'alert', urgent: true, hint: 'Escalated: the boss decides to retry, replan, block or abandon' }),
  help: () => ({ spot: 'ops.help', activity: 'wait', icon: 'wrench', urgent: true, hint: 'The environment broke; triage is diagnosing it' }),
  blocked: () => ({ spot: 'cafe.seat', activity: 'rest', icon: 'stop', hint: 'Blocked on a product decision only a person can make' }),
  abandoned: () => ({ spot: 'cafe.stand', activity: 'rest', icon: 'cross', hint: 'Abandoned by the boss' }),
  merged: () => ({ spot: 'park.bench', activity: 'rest', icon: 'check', hint: 'Merged' }),
  needs_human: () => ({ spot: 'park.bench', activity: 'rest', icon: 'eye', hint: 'Merged; an acceptance criterion needs a person' }),
};
const PHASE_SPOT = { prepare: 'code.wait', code: 'code.wait', verify: 'checks.operator', review: 'review.wait', sync: 'ship.counter', publish: 'ship.counter', ci: 'ship.counter', handoff: 'hq.visitor' };

function driverIntent(t) {
  if (t.stage === 'paused') {
    const spot = PHASE_SPOT[t.phase];
    return spot
      ? { spot, activity: 'sleep', icon: 'zzz', hint: 'The driver isn’t running; the orchestrator relaunches it on its next check' }
      : { spot: 'ops.queue', activity: 'wait', icon: 'clock', hint: 'Waiting for the orchestrator to relaunch the driver' };
  }
  const i = (DRIVER[t.stage] ?? DRIVER.queued)(t);
  if (t.hung) Object.assign(i, { icon: 'question', hint: `${i.hint}. No heartbeat for over 5 minutes: it may be hung` });
  const carried = !['merged', 'needs_human', 'abandoned', 'rehearsed'].includes(t.stage);
  return { ...i, carry: carried ? packageTone(t) : null };
}

// Coders and reviewers work at their desks during their stage, and rest the rest of the time.
function agentIntent(t, role) {
  const mine = role === 'coder' ? 'coding' : 'reviewing';
  const area = role === 'coder' ? 'code' : 'review';
  if (t.stage === mine || (role === 'coder' && t.stage === 'preparing')) {
    const busy = t.busyRole === role;
    if (t.stage === 'preparing') return { spot: `${area}.seat`, activity: 'idle', hint: 'Waiting for the worktree to be ready' };
    return busy
      ? { spot: `${area}.seat`, activity: role === 'coder' ? 'type' : 'review', icon: role === 'coder' ? 'code' : 'search',
        hint: role === 'coder' ? (t.lastVerdict && t.lastVerdict !== 'approve' ? 'Fixing the review findings' : t.lastChecks?.failed?.length ? 'Fixing the failed checks' : 'Implementing the contract') : 'Reviewing the diff against the contract' }
      : { spot: `${area}.seat`, activity: 'wait', icon: 'clock', hint: 'Between calls (an API retry, or the driver is about to start it)' };
  }
  if (t.stage === 'paused' && ((role === 'coder' && ['code', 'prepare'].includes(t.phase)) || (role === 'reviewer' && t.phase === 'review'))) {
    return { spot: `${area}.seat`, activity: 'sleep', icon: 'zzz', hint: 'Paused with its driver' };
  }
  if (DONE_FOR_DEPENDANTS.has(t.state) || t.stage === 'rehearsed') return { spot: 'park.stand', activity: 'rest', hint: 'Done with this task' };
  if (['blocked', 'abandoned'].includes(t.stage)) return { spot: 'cafe.stand', activity: 'rest', hint: 'The task stopped' };
  return { spot: 'cafe.seat', activity: 'rest', hint: role === 'coder' ? 'Not needed right now: the change is with checks, review or the boss' : 'Not needed right now: waits for the next review' };
}

// The boss is in one place at a time, so it goes where the most urgent decision is.
function bossIntent(state) {
  const stages = state.order.map((id) => state.tasks[id].stage);
  if (stages.includes('needs_replan')) return { spot: 'hq.drafting', activity: 'plan', icon: 'pencil', hint: 'Rewriting a contract that turned out wrong' };
  if (stages.includes('ready_to_merge')) return { spot: 'hq.boss', activity: 'review', icon: 'search', hint: 'Checking merge eligibility and reading the diff' };
  if (stages.includes('escalate')) return { spot: 'hq.boss', activity: 'frustrated', icon: 'alert', hint: 'Deciding what to do with an escalated task' };
  if (state.status === 'planning') return { spot: 'hq.boss', activity: 'plan', icon: 'doc', hint: 'Planning: writing and validating contracts' };
  if (state.status === 'finished') return { spot: 'hq.boss', activity: 'idle', icon: 'check', hint: 'The run is finished' };
  return { spot: 'hq.boss', activity: 'idle', hint: state.status === 'running' ? 'Watching the run for events' : 'Waiting' };
}

function orchestratorIntent(state, batch) {
  if (batch.orchestrator === 'done') return { spot: 'park.stand', activity: 'rest', icon: 'check', hint: 'Every task of the batch is finished' };
  if (batch.orchestrator === 'stopped') return { spot: 'ops.orchestrator', activity: 'sleep', icon: 'zzz', hint: 'Not running: `crew start` resumes it' };
  const queued = batch.tasks.filter((id) => ['queued', 'waiting_deps'].includes(state.tasks[id].stage)).length;
  return { spot: 'ops.orchestrator', activity: 'idle', icon: queued ? 'doc' : null, hint: queued ? `Scheduling: ${queued} task${queued === 1 ? '' : 's'} waiting to start` : 'Supervising the drivers' };
}

// actor id → { spot, activity, icon, carry, drop, urgent, hint }
export function intents(state, actors = cast(state)) {
  const out = {};
  for (const a of actors) {
    if (a.role === 'boss') out[a.id] = bossIntent(state);
    else if (a.role === 'orchestrator') out[a.id] = orchestratorIntent(state, state.batches.find((b) => b.name === a.batch));
    else if (a.role === 'driver') out[a.id] = driverIntent(state.tasks[a.task]);
    else if (a.role === 'mechanic') out[a.id] = { spot: 'ops.mechanic', activity: 'repair', icon: 'wrench', hint: 'Diagnosing the environment (triage)' };
    else out[a.id] = agentIntent(state.tasks[a.task], a.role);
  }
  return out;
}

// What each building shows: activity lights, the alert beacon, counters.
export function buildingStatus(state) {
  const list = state ? state.order.map((id) => state.tasks[id]) : [];
  const n = (pred) => list.filter(pred).length;
  const userAlert = state?.alerts.some((a) => a.who === 'user');
  const bossAlert = state?.alerts.some((a) => a.who === 'boss');
  return {
    hq: { alert: userAlert ? 'user' : bossAlert ? 'boss' : null, planning: state?.status === 'planning' },
    ops: { active: state?.batches.filter((b) => b.orchestrator === 'running').length ?? 0, trouble: n((t) => t.stage === 'help') },
    code: { active: n((t) => t.busyRole === 'coder') },
    review: { active: n((t) => t.busyRole === 'reviewer') },
    checks: { active: n((t) => t.stage === 'checking') },
    ship: { active: n((t) => ['syncing', 'publishing', 'ci'].includes(t.stage)), outbox: n((t) => t.stage === 'awaiting_merge'), delivered: n((t) => DONE_FOR_DEPENDANTS.has(t.state)) },
    cafe: { active: 0 },
  };
}

// Which buildings, tasks and stages belong together, for the inspector.
export const BUILDING_STAGES = {
  hq: ['ready_to_merge', 'needs_replan', 'escalate', 'reporting', 'blocked'],
  ops: ['queued', 'help', 'paused'],
  code: ['preparing', 'coding'],
  review: ['reviewing'],
  checks: ['checking'],
  ship: ['syncing', 'publishing', 'ci', 'awaiting_merge', 'merged', 'needs_human'],
  cafe: ['abandoned'],
};
export const BUILDING_QUEUE = { code: ['waiting_deps', 'queued'], checks: ['coding'], review: ['checking'], ship: ['ready_to_merge'], hq: ['reporting'] };

// ---- Moments: short, deterministic reactions to new events (a speech bubble, a stamp, a cheer). ------------------
// They are cosmetic: the intent above already says where everyone is. Each event yields at most a few moments.
export function momentsFor(e, state) {
  const t = e.task ? state.tasks[e.task] : null;
  const id = e.task;
  const say = (actor, text, anim = 'talk') => ({ actor, text, anim });
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  switch (e.type) {
    case 'orchestrator_started': return [say(`orchestrator:${e.batch}`, 'Let’s go, team!')];
    case 'batch_done': return [say(`orchestrator:${e.batch}`, 'Batch done!', 'cheer')];
    case 'driver_launched': {
      const b = t?.batch;
      if (e.reason === 'start') return [say(`orchestrator:${b}`, `New task: ${tag(t)}!`), say(`driver:${id}`, 'On it!')];
      if (e.reason === 'replanned') return [say(`driver:${id}`, 'New plan, here we go.')];
      return [say(`driver:${id}`, 'Back at it.')];
    }
    case 'driver_restarted': return [say(`orchestrator:${t?.batch}`, 'Restarting the driver.')];
    case 'round':
      if (e.step === 'coder') {
        if (e.status === 'needs_replan') return [say(`coder:${id}`, 'This plan won’t work.', 'frustrated')];
        if (e.status === 'blocked') return [say(`coder:${id}`, 'I’m stuck…', 'frustrated')];
        return [say(`coder:${id}`, e.round > 1 ? 'Fixed! Check again.' : 'Done! Off to checks.')];
      }
      if (e.verdict === 'approve') return [say(`reviewer:${id}`, 'Approved!', 'stamp')];
      if (e.verdict === 'needs_replan') return [say(`reviewer:${id}`, 'Back to the drawing board.', 'frustrated')];
      return [say(`reviewer:${id}`, e.open ? `Needs changes (${e.open}).` : 'Needs changes.', 'reject')];
    case 'checks':
      if (e.failed?.length) return [say(`driver:${id}`, `${plural(e.failed.length, 'check')} failed!`, 'frustrated'), say(`coder:${id}`, 'Back to work.')];
      return [say(`driver:${id}`, 'Tests passed!', 'cheer')];
    case 'needs_replan': return [say(`driver:${id}`, 'Boss, we have a problem.', 'frustrated')];
    case 'replanned': return [say('boss', `New plan for ${t ? tag(t) : 'it'}.`)];
    case 'ready_to_merge': return [say(`driver:${id}`, e.pr ? `PR #${e.pr} is ready!` : e.dry_run ? 'Rehearsal approved!' : 'Ready to merge!')];
    case 'merged': return [{ ...say('boss', `Merged ${t ? tag(t) : ''}!`.replace(' !', '!'), 'stamp'), visit: 'ship.boss' }, say(`driver:${id}`, 'Delivered!', 'cheer'), say(`coder:${id}`, 'Woohoo!', 'cheer'), say(`reviewer:${id}`, 'Nice work.', 'cheer')];
    case 'needs_human': return [{ ...say('boss', 'Merged: a person must check it.'), visit: 'ship.boss' }, say(`driver:${id}`, 'Delivered!', 'cheer')];
    case 'rebase_needed': return [say('boss', 'The base moved: sync up.'), say(`driver:${id}`, 'Syncing!')];
    case 'help': return [say(`driver:${id}`, 'Help! The setup broke.', 'frustrated')];
    case 'triage': return [say(`mechanic:${id}`, e.action === 'retry' ? 'Fixed it. Try again!' : 'Can’t fix this one.')];
    case 'retry': return [say(e.by === 'boss' ? 'boss' : `orchestrator:${t?.batch}`, 'Let’s try again.')];
    case 'escalate': return [say(`driver:${id}`, 'Boss, I need a decision.', 'frustrated')];
    case 'blocked': return [say('boss', 'Blocked: this needs a person.', 'frustrated')];
    case 'abandoned': return [say('boss', `Dropping ${t ? tag(t) : 'it'}.`)];
    default: return [];
  }
}

// The moments for every event not seen before. Old events (replayed history) produce none.
export function moments(state, events) {
  return events.flatMap((e) => momentsFor(e, state)).filter((m) => m.actor && !m.actor.endsWith(':undefined'));
}

export { STAGES };

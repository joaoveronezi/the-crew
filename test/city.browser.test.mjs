// The Crew City in a real browser: headless Chrome over the DevTools protocol (test/browser.mjs).
// Skipped when no Chrome is installed. Covers what unit tests can't: the page wiring, clicks on the canvas,
// live updates from a run directory, a lost and recovered connection, a refresh, a phone-sized screen.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromePath, launch } from './browser.mjs';

const SKILL = fileURLToPath(new URL('../skill/', import.meta.url));
const skip = !chromePath() && 'no Chrome installed';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startDashboard(cwd, port) {
  const proc = spawn(process.execPath, [join(SKILL, 'dashboard.mjs'), '--port', String(port)], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  const ready = new Promise((res, rej) => {
    proc.stdout.on('data', (d) => { const m = String(d).match(/127\.0\.0\.1:(\d+)/); if (m) res(Number(m[1])); });
    proc.on('exit', (c) => rej(new Error(`dashboard exited ${c}`)));
  });
  return { proc, ready };
}

describe('the city in a browser', { skip, timeout: 120_000 }, () => {
  let page; let server; let port;
  before(async () => {
    server = startDashboard(fileURLToPath(new URL('..', import.meta.url)), 5600 + Math.floor(Math.random() * 300));
    port = await server.ready;
    page = await launch({ width: 1440, height: 900 });
  });
  after(async () => { await page?.close(); server?.proc.kill(); });

  test('the demo plays, draws the town, and is labelled as a demo', async () => {
    await page.goto(`http://127.0.0.1:${port}/?demo&bench`);
    await page.waitFor('window.__city?.state?.tasks');
    assert.match(await page.eval('document.getElementById("status").textContent'), /^Demo/);
    assert.equal(await page.eval('document.getElementById("replay").hidden'), false);
    assert.match(await page.eval('document.getElementById("banner").textContent'), /not live activity/);
    // The canvas has the town on it, not just the background.
    const colors = await page.eval(`(() => { const c = document.getElementById('city'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; const s = new Set(); for (let i = 0; i < d.length; i += 4 * 97) s.add(d[i] << 16 | d[i + 1] << 8 | d[i + 2]); return s.size; })()`);
    assert.ok(colors > 40, `the city is drawn (${colors} colors)`);
    await page.waitFor('window.__cityBench?.frames > 10', 8000);
    const bench = await page.eval('window.__cityBench');
    assert.ok(bench.median < 16, `a frame costs ${bench.median.toFixed(2)} ms`);
    assert.deepEqual(page.logs.filter((l) => /exception|error/i.test(l)), []);
  });

  test('clicking a character, a place and a task opens the inspector; filters narrow the activity', async () => {
    await page.eval('__city.seek(__city.replay.start + 4000 + 120_000); __city.replay.playing = false; 1');
    await sleep(800);
    const target = await page.eval(`(() => { const r = __city.renderer; const a = __city.sim.actors.get('coder:LOGIN-1'); const s = r.actorScene(a); const q = r.toScreen(s.x, s.y + 8); const b = r.canvas.getBoundingClientRect(); return { x: b.left + q.x / r.dpr, y: b.top + q.y / r.dpr }; })()`);
    await page.click(target.x, target.y);
    await page.waitFor('!document.getElementById("inspector").hidden');
    assert.match(await page.eval('document.getElementById("inspector-body").innerText'), /Coder · #15[\s\S]*Fix the flaky login test/);
    const place = await page.eval(`(() => { const r = __city.renderer; const s = r.sceneOfPlace('cafe'); const q = r.toScreen(s.x, s.y + 40); const b = r.canvas.getBoundingClientRect(); return { x: b.left + q.x / r.dpr, y: b.top + q.y / r.dpr }; })()`);
    await page.click(place.x, place.y);
    await page.waitFor('/Café/.test(document.getElementById("inspector-body").innerText)');
    await page.eval('document.querySelector("#tasks button").click(); 1');
    await page.waitFor('/DARK-1 · issue #12/.test(document.getElementById("inspector-body").innerText)');
    const all = await page.eval('document.querySelectorAll("#activity-body li").length');
    await page.eval('const f = document.getElementById("f-agent"); f.value = "reviewer"; f.dispatchEvent(new Event("change")); 1');
    const reviewers = await page.eval('[...document.querySelectorAll("#activity-body .who")].map((n) => n.textContent)');
    assert.ok(reviewers.length > 0 && reviewers.length < all && reviewers.every((w) => w === 'Reviewer'));
    await page.eval('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); document.getElementById("inspector-close").click(); 1');
    assert.equal(await page.eval('document.getElementById("inspector").hidden'), true);
  });

  test('fits a phone screen without sideways scrolling', async () => {
    await page.size(390, 844, 2);
    await page.goto(`http://127.0.0.1:${port}/?demo`);
    await page.waitFor('window.__city?.state?.tasks');
    assert.ok(await page.eval('document.documentElement.scrollWidth <= window.innerWidth'));
    assert.ok(await page.eval('document.getElementById("city").getBoundingClientRect().height > 250'));
    await page.size(1440, 900, 1);
  });
});

describe('the live city follows a real run directory', { skip, timeout: 120_000 }, () => {
  let page; let repo; let server; let port; let run;
  const events = readFileSync(join(SKILL, 'city/demo/events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const shift = Date.now() - 200_000 - Date.parse(events[0].ts);
  const line = (e) => `${JSON.stringify({ ...e, ts: new Date(Date.parse(e.ts) + shift).toISOString().replace(/\.\d+Z$/, 'Z') })}\n`;
  const stageOf = (id) => page.eval(`__city.state?.tasks['${id}']?.stage`);

  before(async () => {
    repo = mkdtempSync(join(tmpdir(), 'crew-city-live-'));
    execFileSync('git', ['init', '-q'], { cwd: repo });
    run = join(repo, '.claude/crew/runs/20260101-live');
    mkdirSync(run, { recursive: true });
    for (const d of ['contracts', 'batches']) cpSync(join(SKILL, 'city/demo', d), join(run, d), { recursive: true });
    // The run so far: up to DARK-1's approval.
    writeFileSync(join(run, 'events.jsonl'), events.filter((e) => Date.parse(e.ts) - Date.parse(events[0].ts) <= 140_000).map(line).join(''));
    port = 5950 + Math.floor(Math.random() * 40);
    server = startDashboard(repo, port);
    port = await server.ready;
    page = await launch({ width: 1280, height: 800 });
    await page.goto(`http://127.0.0.1:${port}/?run=20260101-live`);
    await page.waitFor('window.__city?.state?.tasks');
  });
  after(async () => { await page?.close(); server?.proc.kill(); rmSync(repo, { recursive: true, force: true }); });

  test('new events in events.jsonl reach the city within seconds', async () => {
    assert.equal(await stageOf('DARK-1'), 'paused', 'approved, no live driver in this fixture');
    appendFileSync(join(run, 'events.jsonl'), line(events.find((e) => e.type === 'ready_to_merge' && e.task === 'DARK-1')));
    await page.waitFor(`__city.state.tasks['DARK-1'].stage === 'ready_to_merge'`, 6000);
    assert.match(await page.eval('document.getElementById("alerts").textContent'), /Waiting on the boss: #12/);
    assert.equal(await page.eval(`__city.sim.actors.get('driver:DARK-1').intent.spot`), 'hq.visitor');
  });

  test('a refresh rebuilds the same state', async () => {
    const before = await page.eval('JSON.stringify(Object.values(__city.state.tasks).map((t) => [t.id, t.stage]))');
    await page.goto(`http://127.0.0.1:${port}/?run=20260101-live`);
    await page.waitFor('window.__city?.state?.tasks');
    assert.equal(await page.eval('JSON.stringify(Object.values(__city.state.tasks).map((t) => [t.id, t.stage]))'), before);
    assert.equal(await page.eval(`(() => { const a = __city.sim.actors.get('driver:DARK-1'); return a.x === a.slot.x && a.y === a.slot.y; })()`), true, 'placed directly, no replay of history');
  });

  test('losing the dashboard shows stale data as stale; reconnecting restores the live state', async () => {
    server.proc.kill();
    await page.waitFor('__city.stale === true', 20_000);
    assert.match(await page.eval('document.getElementById("banner").textContent'), /not live activity/);
    assert.equal(await page.eval('document.getElementById("status").textContent'), 'Disconnected');
    // While it was gone, the boss merged.
    appendFileSync(join(run, 'events.jsonl'), line(events.find((e) => e.type === 'merged' && e.task === 'DARK-1')));
    server = startDashboard(repo, port);
    await server.ready;
    await page.waitFor('__city.stale === false', 20_000);
    await page.waitFor(`__city.state.tasks['DARK-1'].stage === 'merged'`, 6000);
    assert.equal(await stageOf('DARK-2'), 'queued', 'its dependency is merged; it waits for the orchestrator');
  });
});

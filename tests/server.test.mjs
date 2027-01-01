// The HTTP server: guards, the full draft -> build -> predict -> run flow, the Tune bridge,
// reading the board, and the Matsumi logging request (against a local fake - never the real one).
import './fixtures/no-real-apps.mjs'; // never a real app or the internet
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createBoard, loadLocalSettings } from '../server.mjs';
import { testServer } from './fixtures/test-server.mjs';
import { Store } from '../lib/store.mjs';
import { loadBoard, checkMatsumiUrl, matsumiRunFor, resolveMatsumiFile, defaultMatsumiFiles, matsumiAppDataFile, LEGACY_MATSUMI_FILE } from '../lib/matsumi.mjs';
import { loadTuneLib, tuneInputFor, TUNE_MISSING, DEFAULT_TUNE_LIB } from '../lib/tunebridge.mjs';
import { resolveOptions, cheapestBuild } from '../lib/garage.mjs';
import { loadRemote, parseRemote } from '../lib/remote.mjs';
import { localAppHref, tuneHref, MAX_CAR_PARAM } from '../lib/links.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(HERE, 'fixtures', 'runs.json');
const FAKE_TUNE = path.join(HERE, 'fixtures', 'fake-tune.mjs');
const RUNS = JSON.parse(await fs.readFile(FIXTURE, 'utf8'));
const TODAY = '2026-11-28';

const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
const close = (srv) => new Promise((r) => srv.close(r));

function raw(port, urlPath, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method, headers: { host: `127.0.0.1:${port}`, ...(data ? { 'content-type': 'application/json' } : {}), ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

// ---------- a fake Matsumi that behaves like the real one's guards ----------

function fakeMatsumi() {
  const received = [];
  const srv = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const reply = (status, obj) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.method !== 'GET' && req.headers['x-matsumi'] !== '1') return reply(403, { error: 'Missing app header.' });
    if (req.url === '/api/runs' && req.method === 'GET') return reply(200, { runs: RUNS.runs, settings: { leewayMs: 1000 }, dataFile: 'fake' }); // Matsumi 1.1 shape
    if (req.url === '/api/runs' && req.method === 'POST') {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      received.push({ method: req.method, url: req.url, headers: req.headers, body });
      return reply(201, { run: { id: `m${received.length}`, ...body } });
    }
    return reply(404, { error: 'No such API route.' });
  });
  return { srv, received };
}

let dir, store, server, port, matsumi, matsumiPort, matsumiUrl;
const H = { 'x-garage': '1' };

before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'garage-http-'));
  matsumi = fakeMatsumi();
  matsumiPort = await listen(matsumi.srv);
  matsumiUrl = `http://127.0.0.1:${matsumiPort}`;
  store = await new Store(path.join(dir, 'garage.json')).load();
  const board = createBoard(() => loadBoard({ url: matsumiUrl, file: FIXTURE }), { ttlMs: 0 });
  server = testServer({ store, board, tune: () => loadTuneLib(FAKE_TUNE), matsumiUrl, tuneUrl: 'http://127.0.0.1:4181', today: () => TODAY });
  port = await listen(server);
});

after(async () => {
  await close(server);
  await close(matsumi.srv);
});

// ---------- guards ----------

test('health check', async () => {
  const r = await raw(port, '/health');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ok: true, app: 'js-spec-garage' });
});

test('host guard refuses other Host headers (DNS rebinding)', async () => {
  assert.equal((await raw(port, '/health', { headers: { host: 'evil.example' } })).status, 421);
  assert.equal((await raw(port, '/health', { headers: { host: `evil.example:${port}` } })).status, 421);
  assert.equal((await raw(port, '/health', { headers: { host: `127.0.0.1:${port + 1}` } })).status, 421);
  assert.equal((await raw(port, '/health', { headers: { host: `localhost:${port}` } })).status, 200);
});

test('writes need the x-garage header', async () => {
  for (const [method, p] of [['POST', '/api/drafts'], ['PUT', '/api/settings'], ['DELETE', '/api/drafts/x'], ['POST', '/api/drafts/x/result'], ['POST', '/api/drafts/x/matsumi']]) {
    const r = await raw(port, p, { method, body: {} });
    assert.equal(r.status, 403, `${method} ${p}`);
    assert.equal(r.json.error, 'Missing app header.');
  }
  assert.equal((await raw(port, '/api/settings', { method: 'PUT', headers: { 'x-garage': '0' }, body: {} })).status, 403);
});

test('only the fixed list of files is served, with a strict CSP', async () => {
  const home = await raw(port, '/');
  assert.equal(home.status, 200);
  assert.match(home.headers['content-security-policy'], /default-src 'self'.*script-src 'self'.*frame-ancestors 'none'/);
  assert.equal(home.headers['x-content-type-options'], 'nosniff');
  for (const p of ['/app.js', '/app.css', '/menu.css', '/pages.css', '/favicon.svg', '/cars/z-tune.png', '/cars/m-spec.png', '/fonts/saira-600.woff2', '/fonts/saira-800.woff2', '/fonts/OFL.txt', '/lib/garage.mjs', '/lib/time.mjs', '/lib/achievements.mjs', '/lib/links.mjs']) assert.equal((await raw(port, p)).status, 200, p);
  for (const p of ['/server.mjs', '/package.json', '/lib/store.mjs', '/lib/model.mjs', '/data/garage.json', '/tests/fixtures/runs.json', '/..%2fserver.mjs', '/public/index.html']) {
    assert.equal((await raw(port, p)).status, 404, p);
  }
  assert.equal((await raw(port, '/', { method: 'POST' })).status, 404);
  assert.equal((await raw(port, '/api/nope')).status, 404);
});

test('bad JSON and oversized bodies are refused', async () => {
  assert.equal((await raw(port, '/api/drafts', { method: 'POST', headers: H, body: '{nope' })).status, 400);
  assert.equal((await raw(port, '/api/drafts', { method: 'POST', headers: H, body: JSON.stringify({ x: 'a'.repeat(300 * 1024) }) })).status, 413);
});

// ---------- the game over HTTP ----------

test('status and summary', async () => {
  const s = await raw(port, '/api/status');
  assert.equal(s.status, 200);
  assert.equal(s.json.board.available, true);
  assert.equal(s.json.board.source, 'api');
  assert.equal(s.json.board.runs, 99);
  assert.equal(s.json.tune.available, true);
  assert.equal(s.json.settings.matsumiLogging, false);
  const sum = await raw(port, '/api/summary');
  assert.equal(sum.status, 200);
  for (const k of ['drafts', 'bestBeat', 'streak']) assert.ok(k in sum.json, k);
  // The hub's Garage widget reads today's dailies from here: { respec: id | null, stock: id | null }.
  assert.deepEqual(sum.json.dailyPlayed, { respec: null, stock: null });
  assert.deepEqual(s.json.dailyPlayed, sum.json.dailyPlayed);
});

test('the model endpoint reports its real-data error', async () => {
  const r = await raw(port, '/api/model');
  assert.equal(r.status, 200);
  assert.equal(r.json.model.n, 99);
  assert.ok(r.json.model.metrics.looMae > 0);
  assert.ok(r.json.curve.length > 50);
});

test('daily deal is the same every time; free deals honour a seed', async () => {
  const a = await raw(port, '/api/deal?mode=daily');
  const b = await raw(port, '/api/deal?mode=daily');
  assert.equal(a.status, 200);
  assert.deepEqual(a.json.deal, b.json.deal);
  assert.equal(a.json.deal.date, TODAY);
  const f1 = await raw(port, '/api/deal?mode=free&seed=777');
  const f2 = await raw(port, '/api/deal?mode=free&seed=777');
  assert.deepEqual(f1.json.deal, f2.json.deal);
  assert.equal((await raw(port, '/api/deal?mode=free&seed=-1')).status, 400);
  const r1 = await raw(port, '/api/deal?mode=free');
  assert.ok(Number.isInteger(r1.json.deal.seed));
});

async function freeDeal(seed) {
  return (await raw(port, `/api/deal?mode=free&seed=${seed}`)).json.deal;
}

test('the server rejects builds over the budget or the PI cap', async () => {
  const d = await freeDeal(4242);
  const car = d.hand[0];
  const all = Object.fromEntries(resolveOptions(car).map((c) => [c.id, c.options.reduce((a, o) => (o.credits > a.credits ? o : a)).id]));
  const r = await raw(port, '/api/drafts', { method: 'POST', headers: H, body: { mode: 'free', seed: d.seed, car: car.car, choices: all } });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /over the (budget|.* cap)/);
  const wrongCar = await raw(port, '/api/drafts', { method: 'POST', headers: H, body: { mode: 'free', seed: d.seed, car: 'Not A Car', choices: {} } });
  assert.equal(wrongCar.status, 409);
});

let played;

test('full flow: draft, predict, tune, real run, achievements, history', async () => {
  // The daily is a re-spec by default: a real build with a new class target.
  const d = (await raw(port, '/api/deal?mode=daily')).json.deal;
  assert.equal(d.game, 'respec');
  const car = d.hand[0];
  // A build outside the target window is refused...
  const stay = await raw(port, '/api/drafts', { method: 'POST', headers: H, body: { mode: 'daily', date: d.date, car: car.car, choices: car.fitted } });
  assert.equal(stay.status, 400);
  assert.match(stay.json.error, /PI (over|short)/);
  // ...the cheapest build inside it is fine.
  const plan = cheapestBuild(car, car.target.min, car.target.pi);
  const r = await raw(port, '/api/drafts', { method: 'POST', headers: H, body: { mode: 'daily', date: d.date, car: car.car, choices: plan.choices } });
  assert.equal(r.status, 201, r.text);
  const draft = r.json.draft;
  assert.equal(draft.mode, 'daily');
  assert.equal(draft.game, 'respec');
  assert.equal(draft.build.pi, plan.pi);
  assert.equal(draft.build.credits, plan.credits);
  assert.equal(draft.cap.label, car.target.label);
  assert.equal(draft.prediction.anchored, true);
  assert.equal(draft.prediction.realMs, car.realMs, 'anchored on the real run');
  assert.ok(draft.prediction.bandMs <= draft.prediction.stockBandMs, 'tighter than a fresh car');
  assert.ok(draft.prediction.ms > 60_000 && draft.prediction.bandMs >= 500);
  assert.ok(draft.placement.overall >= 1 && draft.placement.overallOf === 100);
  played = draft;

  // Only one daily per date.
  const again = await raw(port, '/api/drafts', { method: 'POST', headers: H, body: { mode: 'daily', date: d.date, car: car.car, choices: plan.choices } });
  assert.equal(again.status, 409);
  assert.equal((await raw(port, '/api/deal?mode=daily')).json.played, draft.id);
  assert.deepEqual((await raw(port, '/api/summary')).json.dailyPlayed, { respec: draft.id, stock: null }, 'the hub sees the daily');
  assert.equal((await raw(port, '/api/drafts', { method: 'POST', headers: H, body: { mode: 'daily', date: '2099-01-01', car: car.car } })).status, 400);

  // Tune bridge (fake Tune lib).
  const t = await raw(port, `/api/drafts/${draft.id}/tune`);
  assert.equal(t.status, 200);
  assert.equal(t.json.available, true);
  assert.equal(t.json.sheet.sections[0].title, 'Tyres');
  assert.equal(t.json.sheet.sections[0].rows[0].value, '2.0 bar');
  assert.equal(t.json.sheet.input.drivetrain, draft.build.drivetrain);

  // The real run.
  assert.equal((await raw(port, `/api/drafts/${draft.id}/result`, { method: 'POST', headers: H, body: { time: 'fast' } })).status, 400);
  const beat = draft.prediction.ms - 1500;
  const res = await raw(port, `/api/drafts/${draft.id}/result`, { method: 'POST', headers: H, body: { time: (beat / 1000).toFixed(3) } });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.draft.result.realMs, beat);
  assert.equal(res.json.draft.result.beat, true);
  assert.ok(res.json.draft.result.achievements.includes('first-run'));
  assert.ok(res.json.draft.result.achievements.includes('daily-driver'));
  assert.deepEqual(res.json.fresh, res.json.draft.result.achievements, 'all fresh on the first run');
  assert.equal(res.json.streak, 1);
  assert.equal((await raw(port, `/api/drafts/${draft.id}/result`, { method: 'POST', headers: H, body: { time: '2:00.000' } })).status, 409);

  const hist = await raw(port, '/api/drafts');
  assert.equal(hist.json.drafts[0].id, draft.id);
  assert.equal(hist.json.unlocked['first-run'].count, 1);
  assert.equal(hist.json.summary.streak, 1);
  const onDisk = JSON.parse(await fs.readFile(store.file, 'utf8'));
  assert.equal(onDisk.drafts[0].result.realMs, beat);
});

// ---------- Matsumi logging ----------

test('Matsumi logging is off by default and only happens on request', async () => {
  assert.equal(matsumi.received.length, 0, 'nothing was sent during the flow above');
  const off = await raw(port, `/api/drafts/${played.id}/matsumi`, { method: 'POST', headers: H });
  assert.equal(off.status, 409);
  assert.match(off.json.error, /switched off/);
  assert.equal(matsumi.received.length, 0);
});

test('Matsumi logging sends exactly the run, with Matsumi\'s header, once', async () => {
  await raw(port, '/api/settings', { method: 'PUT', headers: H, body: { matsumiLogging: true } });
  const r = await raw(port, `/api/drafts/${played.id}/matsumi`, { method: 'POST', headers: H });
  assert.equal(r.status, 201, r.text);
  assert.equal(matsumi.received.length, 1);
  const got = matsumi.received[0];
  assert.equal(got.method, 'POST');
  assert.equal(got.url, '/api/runs');
  assert.equal(got.headers['x-matsumi'], '1');
  assert.match(got.headers['content-type'], /application\/json/);
  assert.equal(got.headers.host, `127.0.0.1:${matsumiPort}`);
  assert.deepEqual(Object.keys(got.body).sort(), ['car', 'class', 'date', 'drivetrain', 'notes', 'pi', 'status', 'time'].sort());
  assert.equal(got.body.car, played.car.car);
  assert.equal(got.body.pi, played.build.pi);
  assert.match(got.body.time, /^\d+:\d{2}\.\d{3}$/);
  assert.ok(['X', 'R', 'S2', 'S1', 'A', 'B', 'C', 'D'].includes(got.body.class));
  assert.ok(['RWD', 'AWD', 'FWD'].includes(got.body.drivetrain));
  assert.match(got.body.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(got.body.status.length <= 120 && got.body.notes.length <= 600);
  assert.equal(r.json.draft.matsumi.runId, 'm1');
  // Not twice.
  assert.equal((await raw(port, `/api/drafts/${played.id}/matsumi`, { method: 'POST', headers: H })).status, 409);
  assert.equal(matsumi.received.length, 1);
});

test('two clicks at once still log the run to Matsumi only once', async () => {
  const s2 = await new Store(path.join(dir, 'twice.json')).load();
  await s2.updateSettings({ matsumiLogging: true });
  await s2.addDraft({ ...structuredClone(played), id: 'twice', matsumi: null, result: { realMs: 140_000, date: TODAY } });
  const srv = testServer({ store: s2, board: createBoard(() => loadBoard({ url: matsumiUrl, file: FIXTURE })), tune: () => loadTuneLib(FAKE_TUNE), matsumiUrl });
  const p = await listen(srv);
  const before = matsumi.received.length;
  try {
    const out = await Promise.all([1, 2, 3].map(() => raw(p, '/api/drafts/twice/matsumi', { method: 'POST', headers: H })));
    assert.deepEqual(out.map((r) => r.status).sort(), [201, 409, 409]);
    assert.equal(matsumi.received.length - before, 1, 'one run reached Matsumi');
  } finally {
    await close(srv);
  }
});

test('two daily lock-ins sent at once: only one is saved', async () => {
  const s2 = await new Store(path.join(dir, 'daily-race.json')).load();
  const srv = testServer({ store: s2, board: createBoard(() => loadBoard({ url: null, file: FIXTURE })), tune: () => loadTuneLib(FAKE_TUNE), matsumiUrl, today: () => TODAY });
  const p = await listen(srv);
  try {
    const d = (await raw(p, '/api/deal?mode=daily')).json.deal;
    const bodies = d.hand.slice(0, 3).map((car) => ({ mode: 'daily', date: d.date, car: car.car, choices: cheapestBuild(car, car.target.min, car.target.pi).choices }));
    const out = await Promise.all(bodies.map((body) => raw(p, '/api/drafts', { method: 'POST', headers: H, body })));
    assert.deepEqual(out.map((r) => r.status).sort(), [201, 409, 409]);
    assert.equal(s2.drafts.length, 1);
  } finally {
    await close(srv);
  }
});

test('binning a daily gives it up: it still counts, and the daily can\'t be played again', async () => {
  const s2 = await new Store(path.join(dir, 'daily-bin.json')).load();
  const srv = testServer({ store: s2, board: createBoard(() => loadBoard({ url: null, file: FIXTURE })), tune: () => loadTuneLib(FAKE_TUNE), matsumiUrl, today: () => TODAY });
  const p = await listen(srv);
  try {
    const d = (await raw(p, '/api/deal?mode=daily')).json.deal;
    const lock = (car) => raw(p, '/api/drafts', { method: 'POST', headers: H, body: { mode: 'daily', date: d.date, car: car.car, choices: cheapestBuild(car, car.target.min, car.target.pi).choices } });
    const first = await lock(d.hand[0]);
    assert.equal(first.status, 201, first.text);
    const id = first.json.draft.id;
    const beat = first.json.draft.prediction.ms - 1500;
    assert.equal((await raw(p, `/api/drafts/${id}/result`, { method: 'POST', headers: H, body: { time: (beat / 1000).toFixed(3) } })).status, 200);
    assert.equal((await raw(p, '/api/summary')).json.streak, 1);
    assert.equal((await raw(p, '/api/deal?mode=daily')).json.played, id);

    // The repro: bin it, deal again, lock in a different car.
    const bin = await raw(p, `/api/drafts/${id}`, { method: 'DELETE', headers: H });
    assert.equal(bin.status, 200, bin.text);
    assert.equal(bin.json.givenUp, true);
    const again = await raw(p, '/api/deal?mode=daily');
    assert.equal(again.json.played, id, 'the given-up daily still counts as played');
    assert.equal(again.json.givenUp, true);
    const second = await lock(d.hand[1]);
    assert.equal(second.status, 409, second.text);
    assert.match(second.json.error, /already played/);
    const st = (await raw(p, '/api/status')).json;
    assert.equal(st.dailyPlayed.respec, id);
    assert.equal(st.dailyGivenUp.respec, true);
    assert.equal(st.dailyGivenUp.stock, false);
    assert.deepEqual((await raw(p, '/api/summary')).json.dailyPlayed, { respec: id, stock: null }, 'the hub still sees it as played');

    // Everything else forgets it: history, the draft routes, summary and streaks.
    const hist = (await raw(p, '/api/drafts')).json;
    assert.deepEqual(hist.drafts, []);
    assert.equal(hist.summary.drafts, 0);
    assert.equal(hist.summary.streak, 0);
    assert.equal(hist.summary.bestBeat, null);
    const sum = (await raw(p, '/api/summary')).json;
    assert.deepEqual([sum.drafts, sum.finished, sum.streak, sum.bestStreak], [0, 0, 0, 0]);
    for (const [method, route] of [['GET', ''], ['GET', '/tune'], ['POST', '/result'], ['DELETE', '']]) {
      assert.equal((await raw(p, `/api/drafts/${id}${route}`, { method, headers: H, body: method === 'POST' ? { time: '2:00.000' } : undefined })).status, 404, `${method} ${route}`);
    }
    assert.equal(s2.allDrafts.length, 1, 'kept in the file, marked binned');

    // A free draft is still deleted outright.
    const f = (await raw(p, '/api/deal?mode=free&seed=31')).json.deal;
    const fc = f.hand[0];
    const free = await raw(p, '/api/drafts', { method: 'POST', headers: H, body: { mode: 'free', seed: f.seed, car: fc.car, choices: cheapestBuild(fc, fc.target.min, fc.target.pi).choices } });
    assert.equal(free.status, 201, free.text);
    const fbin = await raw(p, `/api/drafts/${free.json.draft.id}`, { method: 'DELETE', headers: H });
    assert.equal(fbin.json.givenUp, false);
    assert.equal(s2.allDrafts.length, 1);
  } finally {
    await close(srv);
  }
});

test('two "Log it" requests at once: one result is saved, the other is a quiet 409', async () => {
  const s2 = await new Store(path.join(dir, 'log-twice.json')).load();
  await s2.addDraft({ ...structuredClone(played), id: 'log-twice', mode: 'free', result: null, matsumi: null });
  const srv = testServer({ store: s2, board: createBoard(() => loadBoard({ url: null, file: FIXTURE })), tune: () => loadTuneLib(FAKE_TUNE), matsumiUrl, today: () => TODAY });
  const p = await listen(srv);
  try {
    const out = await Promise.all([1, 2].map(() => raw(p, '/api/drafts/log-twice/result', { method: 'POST', headers: H, body: { time: '2:20.000' } })));
    assert.deepEqual(out.map((r) => r.status).sort(), [200, 409]);
    assert.equal(s2.get('log-twice').result.realMs, 140_000);
  } finally {
    await close(srv);
  }
  // The page sends one request at a time and treats a 409 on a draft that now has a time as done.
  const js = await fs.readFile(path.join(HERE, '..', 'public', 'app.js'), 'utf8');
  const form = js.slice(js.indexOf('function renderRunForm'), js.indexOf('function abandonQuestion'));
  assert.ok(form.includes('if (sending) return;'), 'a second submit while one is out is ignored');
  assert.ok(form.includes('logBtn.disabled = on;'), 'the button is disabled while sending');
  assert.match(form, /err\.status === 409[\s\S]*draftById\(d\.id\)\?\.result/);
});

test('when Matsumi is down, logging says so plainly', async () => {
  const s2 = await new Store(path.join(dir, 'down.json')).load();
  await s2.updateSettings({ matsumiLogging: true });
  await s2.addDraft({ ...structuredClone(played), id: 'down', matsumi: null, result: { realMs: 140_000, date: TODAY } });
  const deadUrl = 'http://127.0.0.1:9'; // nothing listens on the discard port
  const srv = testServer({ store: s2, board: createBoard(() => loadBoard({ url: deadUrl, file: FIXTURE })), tune: () => loadTuneLib(path.join(dir, 'missing.mjs')), matsumiUrl: deadUrl });
  const p = await listen(srv);
  try {
    const r = await raw(p, '/api/drafts/down/matsumi', { method: 'POST', headers: H });
    assert.equal(r.status, 502);
    assert.match(r.json.error, /Matsumi isn't running/);
    // ...and the board falls back to the runs file, and Tune's absence is graceful.
    const st = await raw(p, '/api/status');
    assert.equal(st.json.board.source, 'file');
    assert.equal(st.json.tune.available, false);
    const t = await raw(p, '/api/drafts/down/tune');
    assert.equal(t.json.available, false);
    assert.match(t.json.reason, /Tune not found; open JS SPEC \/\/ TUNE/);
  } finally {
    await close(srv);
  }
});

test('with a Matsumi locator, status and logging use the address it finds at that moment', async () => {
  const s2 = await new Store(path.join(dir, 'located.json')).load();
  await s2.updateSettings({ matsumiLogging: true });
  await s2.addDraft({ ...structuredClone(played), id: 'located', matsumi: null, result: { realMs: 140_000, date: TODAY } });
  await s2.addDraft({ ...structuredClone(played), id: 'located-down', matsumi: null, result: { realMs: 140_000, date: TODAY } });
  let where = 'http://127.0.0.1:9'; // Matsumi not found yet
  let asked = 0;
  const locate = async () => { asked += 1; return where; };
  const srv = testServer({ store: s2, board: createBoard(() => loadBoard({ url: null, file: FIXTURE })), tune: () => loadTuneLib(FAKE_TUNE), matsumiUrl: locate, today: () => TODAY });
  const p = await listen(srv);
  try {
    assert.equal((await raw(p, '/api/status')).json.matsumiUrl, 'http://127.0.0.1:9');
    const down = await raw(p, '/api/drafts/located-down/matsumi', { method: 'POST', headers: H });
    assert.equal(down.status, 502);
    assert.equal(down.json.error, 'Matsumi isn\'t running at http://127.0.0.1:9. Start it from the JS Spec hub, then try again.');

    where = matsumiUrl; // Matsumi turns up (on the fake's port)
    const before = matsumi.received.length;
    assert.equal((await raw(p, '/api/status')).json.matsumiUrl, matsumiUrl);
    const r = await raw(p, '/api/drafts/located/matsumi', { method: 'POST', headers: H });
    assert.equal(r.status, 201);
    assert.equal(matsumi.received.length - before, 1, 'the run went to the address found');
    assert.equal(asked, 4, 'asked again each time, no restart');
  } finally {
    await close(srv);
  }
});

test('matsumiRunFor builds the documented body', () => {
  const body = matsumiRunFor({ ...played, result: { realMs: 139_990, date: TODAY } });
  assert.equal(body.time, '2:19.990');
  assert.equal(body.date, TODAY);
  assert.match(body.status, /^JS Garage draft/);
});

// ---------- board + config ----------

test('loadBoard: API first, then the file, then a plain reason', async () => {
  assert.equal((await loadBoard({ url: matsumiUrl, file: null })).source, 'api');
  const file = await loadBoard({ url: 'http://127.0.0.1:9', file: FIXTURE, timeoutMs: 500 });
  assert.equal(file.source, 'file');
  assert.equal(file.runs.length, 99);
  const none = await loadBoard({ url: 'http://127.0.0.1:9', file: path.join(dir, 'nope.json'), timeoutMs: 500 });
  assert.equal(none.available, false);
  assert.match(none.reason, /isn't running.*no runs file/);
  const before = await fs.readFile(FIXTURE, 'utf8');
  await loadBoard({ url: null, file: FIXTURE });
  assert.equal(await fs.readFile(FIXTURE, 'utf8'), before, 'the runs file is only read');
});

test('loadBoard ignores keys it does not know: the API settings and the 1.1 file version/settings', async (t) => {
  const api = await loadBoard({ url: matsumiUrl, file: null });
  assert.equal(api.source, 'api');
  assert.equal(api.runs.length, 99);
  assert.equal(api.settings, undefined, 'Matsumi settings are not passed on');
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'garage-runs11-'));
  t.after(() => fs.rm(d, { recursive: true, force: true }));
  const file = path.join(d, 'runs.json');
  await fs.writeFile(file, JSON.stringify({ version: 1, settings: { leewayMs: 1000 }, runs: RUNS.runs.slice(0, 7), extra: [1] }));
  const disk = await loadBoard({ url: null, file });
  assert.equal(disk.source, 'file');
  assert.equal(disk.runs.length, 7);
  const none = await loadBoard({ url: 'http://127.0.0.1:9', timeoutMs: 500 });
  assert.equal(none.available, false, 'no file given means no file fallback');
});

test('runs file defaults: the Matsumi 1.1 %APPDATA% file, else ~/.config, then the old sibling folder', () => {
  const appdata = path.join('Z:', 'fake', 'Roaming');
  const home = path.join('Z:', 'fake', 'home');
  assert.equal(matsumiAppDataFile({ APPDATA: appdata }, home), path.join(appdata, 'JS Spec Matsumi', 'runs.json'));
  assert.equal(matsumiAppDataFile({}, home), path.join(home, '.config', 'JS Spec Matsumi', 'runs.json'));
  assert.equal(matsumiAppDataFile({ APPDATA: '' }, home), path.join(home, '.config', 'JS Spec Matsumi', 'runs.json'), 'an empty APPDATA is unset, as in Matsumi');
  assert.deepEqual(defaultMatsumiFiles({ APPDATA: appdata }, home), [path.join(appdata, 'JS Spec Matsumi', 'runs.json'), LEGACY_MATSUMI_FILE]);
  assert.equal(LEGACY_MATSUMI_FILE, path.resolve(HERE, '..', '..', 'js-spec-matsumi', 'data', 'runs.json'));
});

test('runs file precedence: GARAGE_MATSUMI_RUNS > matsumiRuns > first default on disk, and nothing is written', async (t) => {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'garage-paths-'));
  t.after(() => fs.rm(d, { recursive: true, force: true }));
  const env = { APPDATA: path.join(d, 'Roaming') };
  const appFile = matsumiAppDataFile(env);
  const legacy = path.join(d, 'apps', 'js-spec-matsumi', 'data', 'runs.json');
  const candidates = [appFile, legacy];
  const pick = (opts) => resolveMatsumiFile({ env, candidates, ...opts });
  const listing = async () => (await fs.readdir(d, { recursive: true })).sort();

  // Neither exists: name the %APPDATA% file (where Matsumi 1.1 will create it), create nothing.
  assert.deepEqual(await pick(), { file: appFile, from: 'default' });
  assert.deepEqual(await listing(), []);

  // Only the old sibling copy (Matsumi not updated yet): use it.
  await fs.mkdir(path.dirname(legacy), { recursive: true });
  await fs.writeFile(legacy, JSON.stringify({ runs: RUNS.runs.slice(0, 3) }));
  assert.deepEqual(await pick(), { file: legacy, from: 'default' });

  // A directory where the %APPDATA% file should be is not a runs file.
  await fs.mkdir(appFile, { recursive: true });
  assert.deepEqual(await pick(), { file: legacy, from: 'default' });
  await fs.rm(appFile, { recursive: true });

  // Both: the live %APPDATA% file beats the stale sibling copy.
  await fs.mkdir(path.dirname(appFile), { recursive: true });
  await fs.writeFile(appFile, JSON.stringify({ version: 1, settings: { leewayMs: 1000 }, runs: RUNS.runs.slice(0, 5) }));
  assert.deepEqual(await pick(), { file: appFile, from: 'default' });
  assert.equal((await loadBoard({ url: null, file: (await pick()).file })).runs.length, 5);

  // Explicit settings still win, even over files that exist: env > garage.local.json > defaults.
  const mine = path.join(d, 'mine.json');
  const envFile = path.join(d, 'env.json');
  assert.deepEqual(await pick({ local: { matsumiRuns: mine } }), { file: mine, from: 'local' });
  assert.deepEqual(await pick({ env: { ...env, GARAGE_MATSUMI_RUNS: envFile }, local: { matsumiRuns: mine } }), { file: envFile, from: 'env' });
  assert.deepEqual(await pick({ env: { ...env, GARAGE_MATSUMI_RUNS: envFile } }), { file: envFile, from: 'env' });

  // Only looked at: the two runs files are byte-for-byte unchanged and nothing new appeared.
  const before = await listing();
  const bytes = [await fs.readFile(appFile, 'utf8'), await fs.readFile(legacy, 'utf8')];
  for (let i = 0; i < 3; i++) await loadBoard({ url: null, file: (await pick()).file });
  assert.deepEqual(await listing(), before);
  assert.deepEqual([await fs.readFile(appFile, 'utf8'), await fs.readFile(legacy, 'utf8')], bytes);
});

test('a server with no board says so instead of dealing', async () => {
  const srv = testServer({ store: await new Store(path.join(dir, 'empty.json')).load(), board: createBoard(async () => ({ available: false, source: null, runs: [], reason: 'No board.' })) });
  const p = await listen(srv);
  try {
    const r = await raw(p, '/api/deal?mode=free');
    assert.equal(r.status, 503);
    assert.match(r.json.error, /No Matsumi board/);
  } finally {
    await close(srv);
  }
});

test('the Matsumi URL must be local', () => {
  assert.equal(checkMatsumiUrl('http://127.0.0.1:4174/'), 'http://127.0.0.1:4174');
  assert.equal(checkMatsumiUrl('http://localhost:4174'), 'http://localhost:4174');
  assert.throws(() => checkMatsumiUrl('http://example.com:4174'));
  assert.throws(() => checkMatsumiUrl('https://127.0.0.1:4174'));
  assert.throws(() => checkMatsumiUrl('nope'));
});

test('Tune bridge: missing lib degrades gracefully; input matches Tune\'s shape', async () => {
  const missing = await loadTuneLib(path.join(dir, 'nope', 'tune.mjs'));
  assert.equal(missing.available, false);
  assert.equal(missing.reason, TUNE_MISSING);
  const input = tuneInputFor(played);
  for (const k of ['name', 'units', 'weight', 'frontPct', 'powerHp', 'drivetrain', 'compound', 'piClass', 'aero', 'use']) assert.ok(k in input, k);
  assert.ok(['none', 'front', 'rear', 'both'].includes(input.aero));
});

test('Tune bridge against the real Tune maths, when it is installed', async (t) => {
  const real = await loadTuneLib(process.env.GARAGE_TUNE_LIB ?? DEFAULT_TUNE_LIB);
  if (!real.available) return t.skip('JS SPEC // TUNE is not installed here');
  const { tuneSheet } = await import('../lib/tunebridge.mjs');
  const sheet = tuneSheet(real.lib, played);
  assert.ok(sheet.sections.length >= 6);
  for (const s of sheet.sections) for (const row of s.rows) assert.ok(row.label && row.value && !/NaN|undefined/.test(row.value + row.range), `${s.title}: ${row.label}`);
});

// ---------- remote access over Tailscale ----------

const TAILNET = 'pc.tailnet.ts.net';
const ME = 'me@example.com';
const REMOTE = parseRemote({ hosts: [TAILNET], allowedLogins: [ME] });

/** A separate server (own temp store) so these tests can't disturb the shared one. */
async function startGarage(t, remote) {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'garage-remote-'));
  const st = await new Store(path.join(d, 'garage.json')).load();
  const board = createBoard(() => loadBoard({ url: matsumiUrl, file: FIXTURE }), { ttlMs: 0 });
  const srv = testServer({ store: st, board, tune: () => loadTuneLib(FAKE_TUNE), matsumiUrl, tuneUrl: 'http://127.0.0.1:4181', today: () => TODAY, remote });
  const p = await listen(srv);
  t.after(async () => { await close(srv); await fs.rm(d, { recursive: true, force: true }); });
  return p;
}

test('remote: loopback still works', async (t) => {
  const p = await startGarage(t, REMOTE);
  assert.equal((await raw(p, '/health')).status, 200);
  assert.equal((await raw(p, '/api/status', { headers: { host: `localhost:${p}` } })).status, 200);
});

test('remote: a loopback Host sent through Tailscale Serve is not "this PC", whoever is signed in', async (t) => {
  // Serve keeps whatever Host the tailnet client sent and always adds these headers (checked
  // against tailscale 1.104.7), so a loopback Host that arrives with any proxy header is refused.
  const p = await startGarage(t, REMOTE);
  const serve = { 'Tailscale-Headers-Info': 'https://tailscale.com/s/serve-headers', 'X-Forwarded-For': '100.64.0.9', 'X-Forwarded-Host': `127.0.0.1:${p}`, 'X-Forwarded-Proto': 'https' };
  for (const extra of [
    { ...serve, 'Tailscale-User-Login': 'someone@else.com' },
    { ...serve, 'Tailscale-User-Login': ME }, // even the allowed login: from the tailnet, use the tailnet name
    serve, // a tagged device: no identity at all
    { 'X-Forwarded-For': '100.64.0.9' }, { 'Tailscale-User-Login': ME }, { Forwarded: 'for=100.64.0.9' }, { Via: '1.1 proxy' }, { 'X-Real-IP': '100.64.0.9' },
    { Tailscale_User_Login: ME }, { X_Forwarded_For: '100.64.0.9' }, { X_Real_IP: '100.64.0.9' }, // underscore spellings
  ]) {
    for (const loopback of [`127.0.0.1:${p}`, `localhost:${p}`]) {
      assert.equal((await raw(p, '/api/status', { headers: { host: loopback, ...extra } })).status, 421, `${loopback} ${JSON.stringify(extra)}`);
    }
  }
  // The way in from the tailnet is the tailnet name, with the same Serve headers.
  assert.equal((await raw(p, '/api/status', { headers: { host: `${TAILNET}:${p}`, ...serve, 'X-Forwarded-Host': `${TAILNET}:${p}`, 'Tailscale-User-Login': ME } })).status, 200);
  assert.equal((await raw(p, '/api/status', { headers: { host: `${TAILNET}:${p}`, ...serve, 'X-Forwarded-Host': `${TAILNET}:${p}`, 'Tailscale-User-Login': 'someone@else.com' } })).status, 403);
});

test('remote: tailnet host + allowed login gets in; writes still need the app header', async (t) => {
  const p = await startGarage(t, REMOTE);
  const R = { host: `${TAILNET}:${p}`, 'Tailscale-User-Login': ME };
  for (const u of ['/', '/app.js', '/health', '/api/status', '/api/summary']) assert.equal((await raw(p, u, { headers: R })).status, 200, u);
  assert.equal((await raw(p, '/health', { headers: { ...R, 'Tailscale-User-Login': ME.toUpperCase() } })).status, 200);
  assert.equal((await raw(p, '/api/nope', { method: 'POST', headers: R, body: {} })).status, 403);
  assert.equal((await raw(p, '/api/nope', { method: 'POST', headers: { ...R, ...H }, body: {} })).status, 404); // past both guards
});

test('remote: tailnet host with another login or none gets 403', async (t) => {
  const p = await startGarage(t, REMOTE);
  for (const extra of [{ 'Tailscale-User-Login': 'other@example.com' }, {}, { 'Tailscale-User-Login': '' }]) {
    const r = await raw(p, '/api/status', { headers: { host: `${TAILNET}:${p}`, ...extra } });
    assert.equal(r.status, 403, JSON.stringify(extra));
    assert.equal(r.text, 'This app is private.');
  }
});

test('remote: wrong port or spoofed login on another host is still 421', async (t) => {
  const p = await startGarage(t, REMOTE);
  for (const host of [`${TAILNET}:${p + 1}`, TAILNET, `evil.example:${p}`, `${TAILNET}.evil.example:${p}`]) {
    assert.equal((await raw(p, '/api/status', { headers: { host, 'Tailscale-User-Login': ME } })).status, 421, host);
  }
});

test('remote: missing or invalid remote.json leaves remote off', async (t) => {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'garage-remote-'));
  t.after(() => fs.rm(d, { recursive: true, force: true }));
  await fs.writeFile(path.join(d, 'bad.json'), '{ not json');
  for (const remote of [loadRemote(path.join(d, 'missing.json')), loadRemote(path.join(d, 'bad.json')), undefined]) {
    assert.equal(remote?.enabled ?? false, false);
    const p = await startGarage(t, remote);
    assert.equal((await raw(p, '/health', { headers: { host: `${TAILNET}:${p}`, 'Tailscale-User-Login': ME } })).status, 421);
    assert.equal((await raw(p, '/health')).status, 200);
  }
});

test('remote: "Open in Tune" follows the page host instead of a hard-coded name', async () => {
  const js = await fs.readFile(path.join(HERE, '..', 'public', 'app.js'), 'utf8');
  assert.match(js, /const tuneUrl = localAppHref\(tuneHref\(.*\), location\.hostname\);/);
  assert.doesNotMatch(js, /ts\.net/);
  // The rewrite itself (lib/links.mjs) keeps the path, the ?car= query and the hash.
  const href = 'http://127.0.0.1:4181/?car=%7B%22weight%22%3A1400%7D#tune';
  assert.equal(localAppHref(href, 'my-pc.tailnet.ts.net'), 'https://my-pc.tailnet.ts.net:4181/?car=%7B%22weight%22%3A1400%7D#tune');
  assert.equal(localAppHref(href, '127.0.0.1'), href, 'on this PC it stays as it is');
  assert.equal(localAppHref('http://192.168.1.5:4181/', 'my-pc.tailnet.ts.net'), 'http://192.168.1.5:4181/', 'only loopback addresses are rewritten');
  assert.equal(localAppHref('not a url', 'x'), 'not a url');
});

test('"Open in Tune" carries the car as ?car=, the same input Tune\'s maths gets', async () => {
  const draft = { car: { car: '2016 Ford GT350R' }, build: { kg: 1520, frontPct: 54, hp: 610, drivetrain: 'RWD', aspiration: 'na', compound: 'semi', widths: { front: 285, rear: 315 }, piClass: 'S1', aero: 'full' } };
  const input = tuneInputFor(draft);
  const href = tuneHref('http://127.0.0.1:4181', input);
  const m = /^http:\/\/127\.0\.0\.1:4181\/\?car=([^#]+)#tune$/.exec(href);
  assert.ok(m, href);
  assert.deepEqual(JSON.parse(decodeURIComponent(m[1])), input);
  assert.equal(new URL(href).searchParams.get('car'), JSON.stringify(input), 'URLSearchParams reads it back');
  assert.equal(tuneHref('http://127.0.0.1:4181/', input), href, 'a trailing slash on the Tune URL is fine');
  assert.equal(tuneHref('http://127.0.0.1:4181', null), 'http://127.0.0.1:4181', 'no car, plain link');

  // Capped: a silly name is cut, then optional fields go; the numbers Tune needs always stay.
  const long = tuneHref('http://127.0.0.1:4181', { ...input, name: 'x'.repeat(5000), notes: 'é'.repeat(200) });
  const car = JSON.parse(new URL(long).searchParams.get('car'));
  assert.ok(encodeURIComponent(JSON.stringify(car)).length <= MAX_CAR_PARAM);
  assert.equal(car.name, 'x'.repeat(80));
  const room = Math.floor((MAX_CAR_PARAM - encodeURIComponent(JSON.stringify({ ...input, name: '', notes: '' })).length) / 6) - 5;
  const huge = tuneHref('http://127.0.0.1:4181', { ...input, name: 'é'.repeat(80), notes: 'é'.repeat(room) });
  const kept = JSON.parse(new URL(huge).searchParams.get('car'));
  assert.equal(kept.name, undefined, 'the name goes before the numbers');
  for (const k of ['weight', 'frontPct', 'powerHp', 'drivetrain', 'piClass', 'compound', 'tyreWidthF', 'tyreWidthR', 'aero', 'units']) assert.equal(kept[k], input[k], k);
  assert.equal(tuneHref('http://127.0.0.1:4181', { weight: 1, junk: 'x'.repeat(3000) }), 'http://127.0.0.1:4181', 'nothing that fits: plain link');

  // The tune route sends the input, with or without Tune's maths file.
  const t = await raw(port, `/api/drafts/${played.id}/tune`);
  assert.deepEqual(t.json.input, t.json.sheet.input);
  const s2 = await new Store(path.join(dir, 'no-tune.json')).load();
  await s2.addDraft(structuredClone(played));
  const srv = testServer({ store: s2, board: createBoard(() => loadBoard({ url: null, file: FIXTURE })), tune: () => loadTuneLib(path.join(dir, 'missing-tune.mjs')), matsumiUrl, today: () => TODAY });
  const p = await listen(srv);
  try {
    const none = await raw(p, `/api/drafts/${played.id}/tune`);
    assert.equal(none.json.available, false);
    assert.deepEqual(none.json.input, tuneInputFor(played));
  } finally {
    await close(srv);
  }
});

test('local settings: garage.local.json is optional, relative paths resolve from the app folder', async (t) => {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'garage-local-'));
  t.after(() => fs.rm(d, { recursive: true, force: true }));
  const none = await loadLocalSettings(path.join(d, 'missing.json'));
  assert.deepEqual(none.settings, {});
  assert.equal(none.problem, '');

  await fs.writeFile(path.join(d, 'bad.json'), '{ nope');
  const bad = await loadLocalSettings(path.join(d, 'bad.json'));
  assert.deepEqual(bad.settings, {});
  assert.ok(bad.problem);

  const good = path.join(d, 'good.json');
  await fs.writeFile(good, `﻿${JSON.stringify({ matsumiRuns: '../js-spec-matsumi/data/runs.json', tuneUrl: ' http://127.0.0.1:4181 ', tuneLib: 42, other: 'x' })}`);
  const { settings } = await loadLocalSettings(good);
  assert.deepEqual(Object.keys(settings).sort(), ['matsumiRuns', 'tuneUrl']);
  assert.equal(settings.matsumiRuns, path.resolve(HERE, '..', '..', 'js-spec-matsumi', 'data', 'runs.json'));
  assert.equal(settings.tuneUrl, 'http://127.0.0.1:4181');
});

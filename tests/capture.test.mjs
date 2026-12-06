// The screenshot watcher (temp folder, fake OCR), the parts data file and its J50 seed, the
// Garage comparison, the capture settings, and the routes (PC-only writes, a read-only phone).
// Windows OCR itself is never run here: every test injects the OCR runner.
import './fixtures/no-real-apps.mjs'; // never a real app or the internet
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';

import { ScreenWatcher, defaultScreenshotFolder, checkFolder, checkSince, earliestSince, MAX_TRIES } from '../lib/screenwatch.mjs';
import { Capture, captureSettings, checkCaptureInput, DEFAULT_CAPTURE } from '../lib/capture.mjs';
import { TelemetryRecorder } from '../lib/telemetry-udp.mjs';
import { emptyParts, applySeed, addObservation, garageEquivalent, J50_SEED, partKeyOf } from '../lib/partsdata.mjs';
import { Store } from '../lib/store.mjs';
import { createBoard } from '../server.mjs';
import { testServer } from './fixtures/test-server.mjs';
import { loadTuneLib } from '../lib/tunebridge.mjs';
import { parseRemote } from '../lib/remote.mjs';
import { J50_SCREENS, screen } from './fixtures/shop-screens.mjs';
import { dashPacket } from './fixtures/dataout.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const tmp = async (t, name = 'garage-capture-') => {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), name));
  t.after(() => fs.rm(d, { recursive: true, force: true }));
  return d;
};
const PNG = (n) => Buffer.from(`\x89PNG fake screenshot ${n}`);
const T0 = Date.parse('2026-12-02T12:00:00.000Z');
const NOW = Date.now(); // file times on disk are real, so "new since" is measured from now (nothing waits on it)

/** A watcher on a temp folder with a fake OCR that returns `screens[name]`. */
async function makeWatcher(t, { screens = {}, ocr, ...opts } = {}) {
  const dataDir = await tmp(t, 'garage-capture-data-');
  const folder = await tmp(t, 'garage-capture-shots-');
  const calls = [];
  const results = [];
  const w = await new ScreenWatcher({
    dataDir,
    now: () => T0,
    scanEveryMs: 0,
    ocr: ocr ?? (async (file) => { calls.push(path.basename(file)); return screens[path.basename(file)] ?? { width: 1920, height: 1080, lines: [] }; }),
    onResult: async (out, meta) => { results.push(meta); return out.lines.length ? 'saved' : 'not-shop'; },
    ...opts,
  }).load();
  t.after(() => w.stop());
  return { w, dataDir, folder, calls, results };
}

test('screen watcher: reads new screenshots once, leaves everything else alone', async (t) => {
  const { w, dataDir, folder, calls, results } = await makeWatcher(t, { maxBytes: 1000, screens: { 'a.png': screen(J50_SCREENS[0].on) } });
  await fs.writeFile(path.join(folder, 'a.png'), PNG('a'));
  await fs.writeFile(path.join(folder, 'b.JPG'), PNG('b'));
  await fs.writeFile(path.join(folder, 'notes.txt'), 'not an image');
  await fs.writeFile(path.join(folder, 'huge.png'), Buffer.alloc(2000));
  await fs.writeFile(path.join(folder, 'old.png'), PNG('old'));
  await fs.utimes(path.join(folder, 'old.png'), new Date(NOW - 86_400_000), new Date(NOW - 86_400_000));
  await fs.mkdir(path.join(folder, 'dir.png'));
  const before = await fs.readdir(folder);

  await w.start(folder, { since: NOW - 60_000 });
  await w.scanNow();
  assert.deepEqual(calls.sort(), ['a.png', 'b.JPG'], 'only new images under the size cap');
  assert.equal(results.length, 2);
  assert.match(results[0].hash, /^[0-9a-f]{64}$/);

  // Scanning again (or after a restart) reads nothing twice.
  await w.scanNow();
  assert.equal(calls.length, 2);
  await fs.writeFile(path.join(folder, 'copy-of-a.png'), PNG('a'));
  assert.equal(await w.processFile('copy-of-a.png'), 'duplicate');
  const again = await new ScreenWatcher({ dataDir, now: () => T0, scanEveryMs: 0, maxBytes: 1000, ocr: async (f) => { calls.push(path.basename(f)); return { lines: [] }; }, onResult: async () => 'saved' }).load();
  t.after(() => again.stop());
  await again.start(folder, { since: NOW - 60_000 });
  await again.scanNow();
  assert.deepEqual(calls.slice(2), [], 'the processed-hash list survives a restart');

  // Never moved, renamed, changed or deleted.
  assert.deepEqual((await fs.readdir(folder)).sort(), [...before, 'copy-of-a.png'].sort());
  assert.deepEqual(await fs.readFile(path.join(folder, 'a.png')), PNG('a'));
  const processed = JSON.parse(await fs.readFile(path.join(dataDir, 'screens-processed.json'), 'utf8'));
  assert.equal(processed.files.length, 2);
  assert.deepEqual(w.status().counts, { read: 2, saved: 1, review: 0, notShop: 1, failed: 0, skipped: 1 });
});

test('screen watcher: file events are debounced, and nothing is read before it settles', async (t) => {
  const timers = [];
  let cancelled = 0;
  let listener = null;
  const fakeWatch = (folder, opts, cb) => { listener = cb; const e = new EventEmitter(); e.close = () => {}; return e; };
  const { w, folder, calls } = await makeWatcher(t, {
    watch: fakeWatch,
    schedule: (fn, ms) => { const tm = { fn, ms, done: false }; timers.push(tm); return tm; },
    cancel: (tm) => { tm.done = true; cancelled++; },
  });
  await w.start(folder, { since: NOW - 60_000 });
  await w.initialScan; // the first scan (empty folder)
  await fs.writeFile(path.join(folder, 'shot.png'), PNG('s'));
  listener('rename', 'shot.png');
  listener('change', 'shot.png');
  listener('change', 'shot.png');
  listener('change', 'readme.txt');
  listener('change', '../escape.png');
  assert.equal(calls.length, 0, 'nothing read while the file is still being written');
  const live = timers.filter((tm) => !tm.done);
  assert.equal(live.length, 1, 'three events for one file -> one pending read');
  assert.equal(cancelled, 2);
  assert.equal(live[0].ms, 1500);
  live[0].fn();
  await w.chain;
  assert.deepEqual(calls, ['shot.png']);
});

test('screen watcher: OCR failures are retried a few times, then left alone', async (t) => {
  let n = 0;
  const { w, folder } = await makeWatcher(t, { ocr: async () => { n++; throw new Error('Windows OCR has no language installed'); } });
  await fs.writeFile(path.join(folder, 'x.png'), PNG('x'));
  await w.start(folder, { since: NOW - 60_000 });
  await w.initialScan;
  for (let i = 0; i < 5; i++) await w.processFile('x.png');
  assert.equal(n, MAX_TRIES);
  assert.match(w.status().ocrProblem, /no language/);
  assert.equal(w.status().counts.failed, MAX_TRIES);
});

test('screen watcher: a missing folder is a clear error', async (t) => {
  const { w, folder } = await makeWatcher(t);
  await assert.rejects(w.start(path.join(folder, 'nope')), /does not exist/);
  assert.equal(w.watching, false);
});

test('screenshot folder: Game Bar\'s Captures folder from the profile, never a fixed path', () => {
  assert.equal(defaultScreenshotFolder({ platform: 'win32', home: path.join('Z:', 'home', 'someone') }), path.join('Z:', 'home', 'someone', 'Videos', 'Captures'));
  assert.equal(defaultScreenshotFolder({ platform: 'linux', home: '/home/x' }), '');
  assert.equal(defaultScreenshotFolder(), process.platform === 'win32' ? path.join(os.homedir(), 'Videos', 'Captures') : '');
  assert.deepEqual(checkFolder(''), { ok: true, folder: '' });
  assert.equal(checkFolder('relative/path').ok, false);
  assert.equal(checkFolder(`${path.resolve('/')}${'x'.repeat(300)}`).ok, false);
  assert.equal(checkFolder(path.resolve('/shots')).ok, true);
});

test('parts data: the J50 seed from #32 goes in once', () => {
  const d = emptyParts();
  assert.equal(applySeed(d), 22);
  assert.equal(applySeed(d), 0);
  const car = d.cars['2017 ferrari j50'];
  assert.equal(car.stockPi, 772);
  assert.equal(Object.keys(car.parts).length, 22);
  const weight = car.parts[partKeyOf('Weight Reduction', 'Race')].observations[0];
  assert.deepEqual([weight.priceCr, weight.piAfter, weight.piDelta, weight.source], [2350, 796, 24, 'screenshot via chat']);
  const swap = car.parts[partKeyOf('Engine Swap: 6.3L V12 Hybrid', '')].observations[0];
  assert.deepEqual([swap.classAfter, swap.piDelta], ['S2', 36]);
  // Another sighting of the same part is another observation, not a new part.
  addObservation(d, { car: '2017 Ferrari J50', stockPi: 772, part: 'Weight Reduction', level: 'Race', priceCr: 2350, piAfter: 796 }, { at: 'x', source: 'screenshot', file: 'b.png' });
  assert.equal(car.parts[partKeyOf('Weight Reduction', 'Race')].observations.length, 2);
});

test('parts data: compared with Garage\'s current model, which is not changed', () => {
  const j50 = { drivetrain: 'RWD', aspiration: 'na' };
  const weight = garageEquivalent({ part: 'Weight Reduction', level: 'Race' }, j50);
  assert.deepEqual([weight.category, weight.option, weight.credits], ['weight', 'race', 12000], 'Garage: 12,000 CR for race weight reduction (real: 2,350)');
  const intake = garageEquivalent({ part: 'Intake', level: 'Race' }, j50);
  assert.deepEqual([intake.category, intake.credits, intake.lumped], ['engine', 15000, true]);
  assert.equal(garageEquivalent({ part: 'Race Tyre Compound', level: 'Semi-Slick' }, j50).credits, 4000);
  assert.equal(garageEquivalent({ part: 'Drivetrain', level: 'AWD' }, j50).option, 'awd');
  assert.equal(garageEquivalent({ part: 'Transmission', level: 'Race' }, j50).category, 'transmission');
  assert.equal(garageEquivalent({ part: 'Engine Swap: 6.3L V12 Hybrid', level: '' }, j50), null);
  assert.equal(garageEquivalent({ part: 'Front Track Width', level: 'Upgraded' }, j50), null);
  assert.equal(garageEquivalent({ part: 'Twin Turbo', level: 'Race' }, { drivetrain: 'RWD', aspiration: 'turbo' }).option, 'race');
});

test('capture settings: defaults, checks, and "only from now on"', () => {
  assert.deepEqual(captureSettings({}), { telemetry: { enabled: false, port: 5300 }, screenshots: { enabled: false, folder: '', since: null } });
  assert.deepEqual(captureSettings({}), JSON.parse(JSON.stringify(DEFAULT_CAPTURE)));
  const cur = captureSettings({});
  const on = checkCaptureInput({ telemetry: { enabled: true, port: '5301' }, screenshots: { enabled: true } }, cur, '2026-12-02T12:00:00.000Z');
  assert.equal(on.ok, true);
  assert.deepEqual(on.next, { telemetry: { enabled: true, port: 5301 }, screenshots: { enabled: true, folder: '', since: '2026-12-02T12:00:00.000Z' } });
  for (const bad of [{ telemetry: { port: 80 } }, { telemetry: { port: 70000 } }, { telemetry: { port: 'x' } }, { telemetry: { enabled: 'yes' } }, { telemetry: 5 }, { screenshots: { folder: 'relative' } }, { screenshots: { enabled: 1 } }]) {
    assert.equal(checkCaptureInput(bad, cur, 'now').ok, false, JSON.stringify(bad));
  }
});

async function makeCapture(t, { platform = 'win32', screens = {} } = {}) {
  const dataDir = await tmp(t, 'garage-capture-app-');
  const shots = path.join(dataDir, 'shots');
  await fs.mkdir(shots);
  const store = await new Store(path.join(dataDir, 'garage.json')).load();
  const binds = [];
  const fakeSocket = () => {
    const s = new EventEmitter();
    s.bind = (opts, cb) => { binds.push(opts); queueMicrotask(cb); };
    s.address = () => ({ address: binds.at(-1).address, port: binds.at(-1).port });
    s.close = (cb) => cb?.();
    return s;
  };
  let clock = NOW - 60_000;
  const recorder = new TelemetryRecorder({ dataDir, createSocket: fakeSocket, saveEveryMs: 0, now: () => clock });
  const capture = await new Capture({
    dataDir, store, platform, home: dataDir, now: () => clock, recorder,
    ocr: async (file) => screens[path.basename(file)] ?? { width: 1920, height: 1080, lines: [] },
    watcherOptions: { scanEveryMs: 0 },
  }).load();
  t.after(() => capture.stop());
  return { capture, store, dataDir, shots, binds, tick: (ms) => { clock += ms; } };
}

test('capture: screenshots become observations or "needs a look"; nothing to read off Windows', async (t) => {
  const good = screen(J50_SCREENS[8].on); // Weight Reduction
  const unsure = screen(J50_SCREENS[0].on, { piBox: 'none' });
  const { capture, shots, tick } = await makeCapture(t, { screens: { 'good.png': good, 'unsure.png': unsure } });
  assert.equal(capture.parts.data.seeded.length, 1, 'the #32 seed is in from the start');
  const status = await capture.updateSettings({ screenshots: { enabled: true, folder: shots } });
  assert.equal(status.screenshots.watching, true);
  tick(1000);
  for (const [name] of [['good.png'], ['unsure.png'], ['menu.png']]) await fs.writeFile(path.join(shots, name), PNG(name));
  await capture.watcher.scanNow();
  const view = capture.partsView();
  const j50 = view.cars.find((c) => c.car === '2017 Ferrari J50');
  const weight = j50.parts.find((p) => p.part === 'Weight Reduction');
  assert.equal(weight.count, 2, 'the seed row and the screenshot');
  assert.deepEqual([weight.latest.source, weight.latest.file], ['screenshot', 'good.png']);
  assert.deepEqual(weight.gap, { credits: 2350 - 12000, pi: 24 - weight.garage.pi });
  assert.equal(view.review.length, 1);
  assert.equal(view.review[0].file, 'unsure.png');
  assert.match(view.review[0].reasons.join(' '), /PI box/);

  // Checking it by hand saves it and clears the review.
  await capture.addManual({ reviewId: view.review[0].id, car: '2017 Ferrari J50', stockPi: 772, part: 'Intake', level: 'Race', priceCr: 1800, piAfter: 775, effectKind: 'hp', effectValue: 18 });
  const after = capture.partsView();
  assert.equal(after.review.length, 0);
  const intake = after.cars[0].parts.find((p) => p.part === 'Intake');
  assert.deepEqual([intake.count, intake.latest.source, intake.latest.file], [2, 'screenshot (checked)', 'unsure.png']);

  const linux = await makeCapture(t, { platform: 'linux' });
  const off = await linux.capture.updateSettings({ screenshots: { enabled: true } });
  assert.equal(off.screenshots.watching, false);
  assert.equal(off.screenshots.ocr, 'unavailable');
  assert.match(off.screenshots.error, /only works on Windows/);
  const typed = await linux.capture.addManual({ car: 'Test Car', stockPi: 500, part: 'Race Intake', priceCr: 900, piAfter: 503 });
  assert.equal(typed.source, 'typed in');
});

test('capture: the telemetry toggle listens on 127.0.0.1 at the saved port', async (t) => {
  const { capture, store, binds } = await makeCapture(t);
  const on = await capture.updateSettings({ telemetry: { enabled: true } });
  assert.equal(on.telemetry.listening, true);
  assert.deepEqual(binds[0], { port: 5300, address: '127.0.0.1', exclusive: true }, 'a fake socket: nothing is bound in tests');
  assert.equal(store.settings.capture.telemetry.enabled, true);
  const moved = await capture.updateSettings({ telemetry: { port: 5310 } });
  assert.equal(moved.telemetry.port, 5310);
  const off = await capture.updateSettings({ telemetry: { enabled: false } });
  assert.equal(off.telemetry.listening, false);
  const reloaded = await new Store(store.file).load();
  assert.deepEqual(captureSettings(reloaded.settings).telemetry, { enabled: false, port: 5310 });
});

// ---------- routes ----------

const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
function req(port, urlPath, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const r = http.request({ host: '127.0.0.1', port, path: urlPath, method, headers: { host: `127.0.0.1:${port}`, ...(data ? { 'content-type': 'application/json' } : {}), ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
        resolve({ status: res.statusCode, json });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

test('routes: the PC can change capture settings and links; the phone can only look', async (t) => {
  const { capture, store, dataDir, shots } = await makeCapture(t);
  const fh6File = path.join(dataDir, 'fh6-cars.json');
  await fs.writeFile(fh6File, JSON.stringify({ fetchedAt: '2026-12-01T00:00:00.000Z', cars: [{ name: '2017 Ferrari J50', stockPI: 772, stockClass: 'S1', type: 'Modern Supercars' }] }));
  const board = createBoard(async () => ({ available: false, source: 'none', runs: [], reason: 'No board in this test.' }), { ttlMs: 0 });
  const remote = parseRemote({ hosts: ['pc.tailnet.ts.net'], allowedLogins: ['me@example.com'] });
  const srv = testServer({ store, board, tune: () => loadTuneLib(path.join(HERE, 'fixtures', 'fake-tune.mjs')), remote, fh6File, capture, today: () => '2026-12-02' });
  const port = await listen(srv);
  t.after(() => new Promise((r) => srv.close(r)));
  const PC = { 'x-garage': '1' };
  const PHONE = { host: `pc.tailnet.ts.net:${port}`, 'tailscale-user-login': 'me@example.com', 'x-forwarded-for': '100.64.0.9', 'x-garage': '1' };

  // Telemetry data to look at.
  for (let at = 0; at <= 2100; at += 100) capture.recorder.handle(dashPacket({ ordinal: 4321 }), T0 + at);
  await capture.recorder.flush();

  // The phone can read everything...
  for (const p of ['/api/capture', '/api/telemetry', '/api/parts']) {
    const r = await req(port, p, { headers: PHONE });
    assert.equal(r.status, 200, p);
    assert.equal(r.json.readOnly, true, p);
  }
  assert.equal((await req(port, '/api/status', { headers: PHONE })).json.viewer.remote, true);
  // ...but change nothing.
  const writes = [
    ['PUT', '/api/capture/settings', { telemetry: { enabled: true } }],
    ['POST', '/api/capture/scan', {}],
    ['POST', '/api/telemetry/ordinals', { ordinal: 4321, car: '2017 Ferrari J50' }],
    ['DELETE', '/api/telemetry/ordinals?ordinal=4321', undefined],
    ['POST', '/api/parts', { car: 'x', stockPi: 700, part: 'Race Intake', priceCr: 1, piAfter: 701 }],
    ['DELETE', '/api/parts/review/abc', undefined],
    ['POST', '/api/capture/backfill', { since: '2026-12-01' }],
  ];
  for (const [method, p, body] of writes) {
    const r = await req(port, p, { method, headers: PHONE, body });
    assert.equal(r.status, 403, `${method} ${p}`);
    assert.equal(r.json.code, 'pc-only');
  }
  assert.equal(capture.settings.telemetry.enabled, false);

  // The PC: writes need the app header, like every other write.
  assert.equal((await req(port, '/api/capture/settings', { method: 'PUT', body: { telemetry: { enabled: true } } })).status, 403);
  const tel = await req(port, '/api/capture/settings', { method: 'PUT', headers: PC, body: { telemetry: { enabled: true }, screenshots: { folder: shots, enabled: true } } });
  assert.equal(tel.status, 200);
  assert.equal(tel.json.telemetry.listening, true);
  assert.equal(tel.json.telemetry.address, '127.0.0.1');
  assert.equal(tel.json.screenshots.watching, true);
  assert.equal((await req(port, '/api/capture/settings', { method: 'PUT', headers: PC, body: { telemetry: { port: 1 } } })).status, 400);
  assert.equal((await req(port, '/api/capture/scan', { method: 'POST', headers: PC })).status, 200);
  assert.equal((await req(port, '/api/capture/backfill', { method: 'POST', headers: PC, body: { since: '2001-01-01' } })).status, 400);
  const bf = await req(port, '/api/capture/backfill', { method: 'POST', headers: PC, body: { since: isoDay(capture.now()) } });
  assert.equal(bf.status, 200);
  assert.deepEqual(Object.keys(bf.json.backfill), ['since', 'read', 'saved', 'review', 'notShop']);

  // Link an ordinal to a car from the FH6 list, once.
  assert.equal((await req(port, '/api/telemetry/ordinals', { method: 'POST', headers: PC, body: { ordinal: 4321, car: 'Not A Car' } })).status, 400);
  assert.equal((await req(port, '/api/telemetry/ordinals', { method: 'POST', headers: PC, body: { ordinal: 'x', car: '2017 Ferrari J50' } })).status, 400);
  const link = await req(port, '/api/telemetry/ordinals', { method: 'POST', headers: PC, body: { ordinal: 4321, car: '2017 ferrari j50' } });
  assert.equal(link.status, 200);
  assert.equal(link.json.link.car, '2017 Ferrari J50');
  const seen = await req(port, '/api/telemetry', { headers: PC });
  assert.equal(seen.json.readOnly, false);
  assert.deepEqual(seen.json.sightings[0].car, { car: '2017 Ferrari J50', source: 'linked' });
  assert.equal((await req(port, '/api/telemetry/ordinals?ordinal=4321', { method: 'DELETE', headers: PC })).json.removed, true);

  // Typed-in parts and the comparison.
  assert.equal((await req(port, '/api/parts', { method: 'POST', headers: PC, body: { car: '2017 Ferrari J50' } })).status, 400);
  const added = await req(port, '/api/parts', { method: 'POST', headers: PC, body: { car: '2017 Ferrari J50', stockPi: '772', part: 'Sport Intake', priceCr: '900', piAfter: '774', effectKind: 'hp', effectValue: '9' } });
  assert.equal(added.status, 201);
  const parts = await req(port, '/api/parts', { headers: PC });
  const j50 = parts.json.cars.find((c) => c.car === '2017 Ferrari J50');
  assert.equal(j50.parts.length, 23);
  const sport = j50.parts.find((p) => p.level === 'Sport');
  assert.deepEqual([sport.garage.category, sport.garage.option, sport.gap.credits], ['engine', 'sport', 900 - 7500]);
  assert.equal((await req(port, '/api/parts/review/nope', { method: 'DELETE', headers: PC })).status, 404);
  assert.equal((await req(port, '/api/capture/other', { headers: PC })).status, 404);
});

// ---------- reading older screenshots (backfill) ----------

const DAY = 86_400_000;
const isoDay = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
/** OCR of a race-results screen: a class + PI, the car and prize credits, but no part. */
const raceResults = {
  width: 1920, height: 1080, lines: [
    { text: 'S1 772', x: 40, y: 40, w: 110, h: 30 }, { text: '2017 Ferrari J50', x: 165, y: 40, w: 220, h: 30 },
    { text: 'RACE RESULTS', x: 800, y: 120, w: 300, h: 40 }, { text: '1st', x: 300, y: 300, w: 40, h: 30 },
    { text: 'S1 800', x: 1050, y: 300, w: 110, h: 30 }, { text: 'CR 25,000', x: 1300, y: 300, w: 160, h: 30 },
    { text: 'SKILL POINTS +3', x: 1300, y: 360, w: 220, h: 30 },
  ],
};

test('read since: a date up to 30 days back, never the future', () => {
  const now = new Date(2026, 11, 2, 18, 30).getTime();
  assert.equal(earliestSince(now), new Date(2026, 10, 2).getTime());
  assert.deepEqual(checkSince('2026-11-25', now), { ok: true, ms: new Date(2026, 10, 25).getTime() });
  assert.equal(checkSince('2026-11-02', now).ok, true, 'exactly 30 days back is allowed');
  assert.match(checkSince('2026-11-01', now).error, /30 days/);
  assert.match(checkSince('2026-12-03', now).error, /future/);
  assert.equal(checkSince('2026-12-02T09:15', now).ok, true);
  for (const bad of ['', 'yesterday', '2026-02-30', '2026-13-01', null, 12345]) assert.equal(checkSince(bad, now).ok, false, String(bad));
});

test('read older screenshots: picks up shots taken before reading was on, within the cap, once', async (t) => {
  const shop = screen(J50_SCREENS[5].on); // Twin Turbo
  const screens = { 'shop-5-days.png': shop, 'too-old.png': screen(J50_SCREENS[6].on), 'race-results.png': raceResults };
  for (let i = 0; i < 25; i++) screens[`photo-${i}.png`] = { width: 1920, height: 1080, lines: [{ text: `Photo mode ${i}`, x: 20, y: 1000, w: 200, h: 30 }, { text: 'CR 1,000', x: 1600, y: 40, w: 150, h: 30 }] };
  const { capture, shots } = await makeCapture(t, { screens });
  const now = NOW - 60_000; // the capture clock
  const write = async (name, ageDays) => {
    await fs.writeFile(path.join(shots, name), PNG(name));
    await fs.utimes(path.join(shots, name), new Date(now - ageDays * DAY), new Date(now - ageDays * DAY));
  };
  await write('shop-5-days.png', 5);
  await write('race-results.png', 3);
  await write('too-old.png', 40);
  for (let i = 0; i < 25; i++) await write(`photo-${i}.png`, 2);

  // Switched on today: older screenshots aren't read...
  await capture.updateSettings({ screenshots: { enabled: true, folder: shots } });
  await capture.watcher.initialScan;
  await capture.watcher.scanNow();
  assert.equal(capture.watcher.counts.read, 0);

  // ...until you ask. More than 30 days back is refused.
  await assert.rejects(capture.backfill({ since: isoDay(now - 45 * DAY) }), /30 days/);
  const r = await capture.backfill({ since: isoDay(earliestSince(now)) });
  assert.deepEqual(r.backfill, { since: new Date(earliestSince(now)).toISOString(), read: 27, saved: 1, review: 0, notShop: 26 });
  assert.equal(r.settings.screenshots.since, r.backfill.since);
  const view = capture.partsView();
  assert.equal(view.review.length, 0, 'race results and photos never reach "Needs a look"');
  const turbo = view.cars[0].parts.find((p) => p.part === 'Twin Turbo');
  assert.deepEqual([turbo.count, turbo.latest.file], [2, 'shop-5-days.png']);

  // Again: everything there was already read (by hash), and the 40-day-old one stays unread.
  const again = await capture.backfill({ since: isoDay(earliestSince(now)) });
  assert.equal(again.backfill.read, 0);
  const processed = JSON.parse(await fs.readFile(path.join(capture.watcher.processed.file), 'utf8'));
  assert.equal(processed.files.some((f) => f.file === 'too-old.png'), false);
  assert.equal(processed.files.length, 27);
  // Never moved or deleted.
  assert.equal((await fs.readdir(shots)).length, 28);

  // Off Windows there is nothing to read with.
  const linux = await makeCapture(t, { platform: 'linux' });
  await assert.rejects(linux.capture.backfill({ since: isoDay(now) }), /only works on Windows/);
});

test('routes: without capture set up, the routes say so', async (t) => {
  const dataDir = await tmp(t);
  const store = await new Store(path.join(dataDir, 'garage.json')).load();
  const board = createBoard(async () => ({ available: false, source: 'none', runs: [], reason: 'No board in this test.' }), { ttlMs: 0 });
  const srv = testServer({ store, board, tune: () => loadTuneLib(path.join(HERE, 'fixtures', 'fake-tune.mjs')) });
  const port = await listen(srv);
  t.after(() => new Promise((r) => srv.close(r)));
  assert.equal((await req(port, '/api/capture')).status, 503);
});

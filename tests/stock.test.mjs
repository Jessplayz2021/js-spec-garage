// From stock: the stock specs store, the FH6 list importer, the stock pool, and the server routes.
import './fixtures/no-real-apps.mjs'; // never a real app or the internet
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { validateStockSpec, specKey } from '../lib/stockspecs.mjs';
import { parseFh6, rowToCar, guessDrivetrain, saveFh6, loadFh6, fetchFh6Page, fh6Facets, decodeEntities, FH6_USER_AGENT, FH6_URLS } from '../lib/fh6.mjs';
import { stockPool, classWeights } from '../lib/stockpool.mjs';
import { boardCars } from '../lib/cars.mjs';
import { deal, cheapestBuild, computeBuild, limitsFor } from '../lib/garage.mjs';
import { Store } from '../lib/store.mjs';
import { createBoard } from '../server.mjs';
import { testServer } from './fixtures/test-server.mjs';
import { loadBoard } from '../lib/matsumi.mjs';
import { loadTuneLib } from '../lib/tunebridge.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(HERE, 'fixtures', 'runs.json');
const SAMPLE = await fs.readFile(path.join(HERE, 'fixtures', 'fh6-sample.html'), 'utf8');
const RUNS = JSON.parse(await fs.readFile(FIXTURE, 'utf8'));
const CARS = boardCars(RUNS);
const tmpDir = () => fs.mkdtemp(path.join(os.tmpdir(), 'garage-stock-'));

// ---------- validation ----------

test('stock specs: a good entry is cleaned up and keyed by name', () => {
  const v = validateStockSpec({ car: '  2017 Alfa Romeo   Giulia Quadrifoglio ', stockPi: '712', stockClass: 's1', drivetrain: 'rwd', hp: '', kg: 1580 });
  assert.equal(v.ok, true);
  assert.equal(v.key, '2017 alfa romeo giulia quadrifoglio');
  assert.deepEqual(v.spec, { car: '2017 Alfa Romeo Giulia Quadrifoglio', stockPi: 712, stockClass: 'S1', drivetrain: 'RWD', hp: null, kg: 1580 });
  assert.equal(validateStockSpec({ car: 'X', stockPi: 650, drivetrain: 'AWD' }).spec.stockClass, 'A', 'class follows the PI when left out');
});

test('stock specs: the PI, the class, the drivetrain and the optional numbers are all checked', () => {
  const base = { car: 'Car', stockPi: 650, drivetrain: 'RWD' };
  const err = (over) => validateStockSpec({ ...base, ...over });
  assert.equal(err({ car: '' }).field, 'car');
  assert.equal(err({ car: 'x'.repeat(121) }).field, 'car');
  for (const pi of [99, 1000, 650.5, 'abc', '', null]) assert.equal(err({ stockPi: pi }).field, 'stockPi', String(pi));
  const mismatch = err({ stockClass: 'S1' });
  assert.equal(mismatch.field, 'stockClass');
  assert.match(mismatch.error, /650 PI is class A, not S1/);
  assert.equal(err({ stockClass: 'Z' }).field, 'stockClass');
  assert.equal(err({ drivetrain: '4WD' }).field, 'drivetrain');
  assert.equal(err({ hp: 20 }).field, 'hp');
  assert.equal(err({ hp: '300.5' }).field, 'hp');
  assert.equal(err({ kg: 6000 }).field, 'kg');
  assert.ok(err({ hp: 3000, kg: 400 }).ok);
  assert.ok(err({ stockPi: 999, stockClass: 'X' }).ok);
});

test('stock specs store: saved atomically, survive a reload, invalid ones never reach the file', async () => {
  const dir = await tmpDir();
  const file = path.join(dir, 'garage.json');
  const store = await new Store(file).load();
  assert.deepEqual(store.stockSpecs, {});
  const saved = await store.setStockSpec({ car: 'Test Car', stockPi: 700, drivetrain: 'AWD', hp: 400 });
  assert.equal(saved.key, 'test car');
  await assert.rejects(store.setStockSpec({ car: 'Bad', stockPi: 5000, drivetrain: 'AWD' }), /100 to 999/);
  const onDisk = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.deepEqual(Object.keys(onDisk.stockSpecs), ['test car']);
  assert.equal(onDisk.stockSpecs['test car'].stockClass, 'A');
  assert.deepEqual((await fs.readdir(dir)).filter((f) => f.endsWith('.tmp')), []);
  const again = await new Store(file).load();
  assert.equal(again.stockSpecs['test car'].hp, 400);
  await again.removeStockSpec('test car');
  await assert.rejects(again.removeStockSpec('test car'), /no stock specs/);
  // The mode you last played is remembered; nonsense is ignored.
  await again.updateSettings({ game: 'stock' });
  await again.updateSettings({ game: 'drift' });
  assert.equal((await new Store(file).load()).settings.game, 'stock');
});

// ---------- the FH6 list ----------

test('FH6 parser: reads the table, decodes entities, skips broken rows and counts them', () => {
  const p = parseFh6(SAMPLE);
  assert.equal(p.format, 'html');
  assert.equal(p.rows, 10);
  assert.equal(p.cars.length, 6);
  assert.equal(p.skipped, 4);
  assert.deepEqual(Object.keys(p.reasons).sort(), ['class S2 doesn\'t match 750 PI', 'duplicate', 'no car name', 'unreadable class "fast"'].sort());
  assert.equal(p.sourceUpdated, 'November 2026');
  const dune = p.cars.find((c) => c.make === 'Dune & Co');
  assert.deepEqual(dune, { make: 'Dune & Co', name: '2021 Dune & Co Scrambler', year: 2021, type: 'Pickups & 4x4\'s', stockPI: 610, stockClass: 'A', country: 'USA', collection: 'Seasonal', addOns: '' });
  assert.equal(p.cars.find((c) => c.make === 'Eiko').name, '2003 Eiko Type-Z', 'tags inside a cell are dropped');
  assert.equal(p.cars.find((c) => c.make === 'Corvo').addOns, 'Car Pass');
  assert.equal(decodeEntities('&#x41;&#66;&lt;&gt;&amp;&nbsp;&bogus;'), 'AB<>& &bogus;');
});

test('FH6 parser: the same rows as Markdown pipes or JSON work too; junk gives nothing', () => {
  const md = '| Make | Car Name | Car Type | Car Class | Country | Collection | Add-Ons |\n|---|---|---|---|---|---|---|\n| Alder | 1972 Alder Sprint GT | Classic Sports Cars | 512 B | UK | Autoshow, Wheelspin |  |\n| Fjord | 2024 Fjord Polar R | Hypercars | 921 R | Sweden | Autoshow |  |';
  const m = parseFh6(md);
  assert.equal(m.format, 'markdown');
  assert.deepEqual(m.cars.map((c) => [c.name, c.stockPI, c.stockClass]), [['1972 Alder Sprint GT', 512, 'B'], ['2024 Fjord Polar R', 921, 'R']]);
  const j = parseFh6(JSON.stringify({ data: { cars: [{ Make: 'Alder', 'Car Name': '1972 Alder Sprint GT', 'Car Type': 'Classic Sports Cars', 'Car Class': '512 B', Country: 'UK' }] } }));
  assert.equal(j.format, 'json');
  assert.equal(j.cars[0].stockPI, 512);
  const wrapped = parseFh6(JSON.stringify([{ html: SAMPLE }]));
  assert.equal(wrapped.cars.length, 6, 'a JSON file carrying the table\'s HTML');
  assert.equal(parseFh6('<html><body>Nothing here</body></html>').cars.length, 0);
  assert.equal(parseFh6('').rows, 0);
  assert.equal(rowToCar(['a']).skip, 'too few columns');
});

test('drivetrain from the name or type: the name wins and isn\'t a guess; everything else is', () => {
  assert.deepEqual(guessDrivetrain('2023 Audi R8 Coupé V10 GT RWD', 'Modern Supercars'), { drivetrain: 'RWD', source: 'name' });
  assert.deepEqual(guessDrivetrain('1984 Audi Sport quattro', 'Retro Rally'), { drivetrain: 'AWD', source: 'name' });
  assert.deepEqual(guessDrivetrain('2022 BMW iX xDrive50', 'Modern Super Saloons'), { drivetrain: 'AWD', source: 'name' });
  assert.deepEqual(guessDrivetrain('2024 Mercedes-AMG GT 63 4Matic+', 'GT Cars'), { drivetrain: 'AWD', source: 'name' });
  assert.deepEqual(guessDrivetrain('2019 Bronte Vanta AWD', ''), { drivetrain: 'AWD', source: 'name' });
  assert.deepEqual(guessDrivetrain('2017 Nissan GT-R', 'Modern Supercars'), { drivetrain: 'AWD', source: 'guess' }, 'Garage\'s own lookup');
  assert.deepEqual(guessDrivetrain('2021 Dune & Co Scrambler', 'Pickups & 4x4\'s'), { drivetrain: 'AWD', source: 'guess' }, 'by type');
  assert.deepEqual(guessDrivetrain('2003 Eiko Type-Z', 'Retro Hot Hatch'), { drivetrain: 'FWD', source: 'guess' });
  assert.deepEqual(guessDrivetrain('1998 Corvo Stradale', 'Retro Supercars'), { drivetrain: 'RWD', source: 'guess' });
});

test('FH6 save/load: atomic, records the source and date, and refuses to replace a list with nothing', async () => {
  const dir = await tmpDir();
  const file = path.join(dir, 'fh6-cars.json');
  assert.equal((await loadFh6(file)).available, false);
  assert.match((await loadFh6(file)).reason, /Not downloaded yet/);
  const data = await saveFh6(SAMPLE, { file, source: 'https://example.test/list', fetchedAt: '2026-11-28T10:00:00.000Z' });
  assert.equal(data.counts.cars, 6);
  assert.equal(data.counts.skipped, 4);
  const loaded = await loadFh6(file);
  assert.equal(loaded.available, true);
  assert.equal(loaded.count, 6);
  assert.equal(loaded.source, 'https://example.test/list');
  assert.equal(loaded.fetchedAt, '2026-11-28T10:00:00.000Z');
  assert.equal(loaded.sourceUpdated, 'November 2026');
  await assert.rejects(saveFh6('<p>blocked</p>', { file, source: 'x' }), /doesn't look like the FH6 car list/);
  assert.equal((await loadFh6(file)).count, 6, 'the old list is untouched');
  assert.deepEqual((await fs.readdir(dir)).filter((f) => f.endsWith('.tmp')), []);
  const facets = fh6Facets(loaded.cars);
  assert.deepEqual(facets.decades.map((d) => d.value), [1970, 1990, 2000, 2010, 2020]);
  assert.ok(facets.types.some((t) => t.value === 'Hypercars' && t.n === 1));
});

test('FH6 fetch: one polite request with a generic User-Agent, the fallback URL only on failure', async () => {
  const calls = [];
  const ok = async (url, init) => { calls.push([url, init.headers['user-agent']]); return { ok: true, status: 200, text: async () => SAMPLE }; };
  const got = await fetchFh6Page({ fetchImpl: ok });
  assert.equal(got.url, FH6_URLS[0]);
  assert.deepEqual(calls, [[FH6_URLS[0], FH6_USER_AGENT]]);
  assert.equal(FH6_USER_AGENT, 'js-spec-garage/1.0');
  const seen = [];
  const flaky = async (url) => { seen.push(url); return url === FH6_URLS[0] ? { ok: false, status: 503, text: async () => '' } : { ok: true, status: 200, text: async () => SAMPLE }; };
  assert.equal((await fetchFh6Page({ fetchImpl: flaky })).url, FH6_URLS[1]);
  assert.deepEqual(seen, FH6_URLS);
  await assert.rejects(fetchFh6Page({ fetchImpl: async () => { throw new Error('offline'); } }), /Save the page from your browser/);
});

test('FH6 fetch: an endless or oversized reply is cut off at the cap, not read into memory first', async () => {
  let pulled = 0;
  const endless = () => new Response(new ReadableStream({ pull(c) { pulled++; c.enqueue(new Uint8Array(64 * 1024)); } }), { status: 200 });
  await assert.rejects(fetchFh6Page({ fetchImpl: async () => endless(), urls: [FH6_URLS[0]], maxBytes: 1024 * 1024 }), /the page was too big/);
  assert.ok(pulled <= 20, `stopped after ${pulled} chunks of 64 KB`);
  // A declared length over the cap is refused without reading at all.
  pulled = 0;
  const declared = new Response(new ReadableStream({ pull(c) { pulled++; c.enqueue(new Uint8Array(10)); } }), { status: 200, headers: { 'content-length': String(9 * 1024 * 1024) } });
  await assert.rejects(fetchFh6Page({ fetchImpl: async () => declared, urls: [FH6_URLS[0]] }), /too big/);
  assert.ok(pulled <= 1);
  // A real streamed page under the cap still comes through whole.
  const got = await fetchFh6Page({ fetchImpl: async () => new Response(SAMPLE, { status: 200 }) });
  assert.equal(got.text, SAMPLE);
});

test('FH6 parser: broken HTML is read in one pass, so a hostile page can\'t hang the server', () => {
  // Thousands of rows with no closing tags used to take tens of seconds (each one scanned to the end).
  const unclosed = `<table>${'<tr><td>Alder<td>1972 Alder Sprint GT<td>Classic<td>512 B'.repeat(20_000)}</table>`;
  let t0 = performance.now();
  const p = parseFh6(unclosed);
  assert.ok(performance.now() - t0 < 2000, `${Math.round(performance.now() - t0)} ms`);
  assert.equal(p.rows, 20_000, 'a missing </td> or </tr> ends the cell or row where the next one starts');
  assert.equal(p.cars.length, 1, 'the rest are duplicates');
  t0 = performance.now();
  parseFh6(`<table><tr>${'<td'.repeat(200_000)}</table><p>${'<'.repeat(500_000)}`);
  assert.ok(performance.now() - t0 < 2000, 'stray "<" with no ">"');
  // <track>, <thead> and <tbody> are not rows or cells.
  const tricky = parseFh6('<table><thead><tr><th>Make</th><th>Car Name</th><th>Car Type</th><th>Car Class</th></tr></thead><tbody><track><tr><td>M</td><td>2020 Real Car</td><td>T</td><td>650 A</td></tr></tbody></table>');
  assert.deepEqual(tricky.cars.map((c) => c.name), ['2020 Real Car']);
  assert.equal(tricky.rows, 1);
});

// ---------- the stock pool and From-stock deals ----------

const FH6 = parseFh6(SAMPLE).cars;
// Made-up stock specs for a few board cars (the fixture itself has none).
const SPECS = Object.fromEntries(CARS.filter((c) => c.best.class === 'S2').slice(0, 12).map((c) => [c.key, { car: c.car, stockPi: c.best.pi - 120, drivetrain: c.drivetrain, hp: null, kg: null }]));

test('stock pool: FH6 cars and your specs; your specs win, including a corrected drivetrain', () => {
  const corrected = { ...SPECS, [specKey('1998 Corvo Stradale')]: { car: '1998 Corvo Stradale', stockPi: 845, drivetrain: 'AWD', hp: 600, kg: 1300 } };
  const pool = stockPool({ fh6: FH6, specs: corrected, board: CARS });
  assert.equal(pool.length, FH6.length + Object.keys(SPECS).length);
  const corvo = pool.find((c) => c.car === '1998 Corvo Stradale');
  assert.equal(corvo.drivetrain, 'AWD');
  assert.equal(corvo.drivetrainSource, 'player');
  assert.equal(corvo.source, 'fh6+player');
  assert.equal(corvo.type, 'Retro Supercars', 'list details kept');
  assert.equal(pool.find((c) => c.car === '2019 Bronte Vanta AWD').drivetrainSource, 'name');
  assert.ok(pool.every((c) => Number.isFinite(c.stockPi) && c.eligibleBy === 'stock'));
  for (const c of pool.filter((x) => SPECS[x.key])) assert.ok(c.board, 'specced board cars keep their board run');
  // Filters: a car without the detail is left out once the filter is set.
  assert.deepEqual(stockPool({ fh6: FH6, specs: SPECS, filters: { country: 'Sweden' } }).map((c) => c.car), ['2024 Fjord Polar R']);
  assert.deepEqual(stockPool({ fh6: FH6, filters: { decade: 1990 } }).map((c) => c.car), ['1998 Corvo Stradale']);
  assert.deepEqual(stockPool({ fh6: FH6, filters: { type: 'Hypercars' } }).map((c) => c.car), ['2024 Fjord Polar R']);
});

test('From-stock deals only use cars with stock specs (unless you ask for board cars to fill in)', () => {
  const pool = stockPool({ specs: SPECS, board: CARS });
  const keys = new Set(Object.keys(SPECS));
  for (let seed = 0; seed < 200; seed++) {
    const d = deal(pool, seed, { classWeights: classWeights(CARS) });
    for (const c of d.hand) {
      assert.ok(keys.has(c.key), `${c.car} has specs`);
      assert.equal(c.needsSpecs, false);
      assert.equal(c.basePi, SPECS[c.key].stockPi);
      assert.ok(c.basePi < d.cap.pi);
      const plan = cheapestBuild(c, 100, d.cap.pi);
      assert.ok(computeBuild(c, plan.choices, limitsFor(d, c)).ok);
    }
  }
  // Nothing entered and no list: a plain explanation, not a crash.
  assert.throws(() => deal(stockPool({ board: CARS }), 1, { classWeights: classWeights(CARS) }), /No cars with stock specs yet/);
  // Board cars you'll fill in: flagged, and only board cars can be.
  const withBoard = stockPool({ specs: SPECS, board: CARS, includeBoard: true });
  let flagged = 0;
  for (let seed = 0; seed < 50; seed++) {
    for (const c of deal(withBoard, seed, { classWeights: classWeights(CARS) }).hand) {
      if (c.needsSpecs) { flagged++; assert.ok(CARS.some((b) => b.key === c.key)); assert.equal(c.basePi, null); }
    }
  }
  assert.ok(flagged > 0);
});

test('typing in a board car\'s specs mid-deal never reshuffles the hand', () => {
  const pool = (specs) => stockPool({ fh6: FH6, specs, board: CARS, includeBoard: true });
  const d1 = deal(pool(SPECS), 99, { classWeights: classWeights(CARS) });
  const gap = d1.hand.find((c) => c.needsSpecs);
  assert.ok(gap, 'this seed deals a car without specs');
  const more = { ...SPECS, [gap.key]: { car: gap.car, stockPi: 650, drivetrain: 'RWD', hp: null, kg: null } };
  const d2 = deal(pool(more), 99, { classWeights: classWeights(CARS) });
  assert.deepEqual(d2.hand.map((c) => c.key), d1.hand.map((c) => c.key));
  assert.equal(d2.hand.find((c) => c.key === gap.key).basePi, 650);
});

test('From-stock daily is deterministic per day and per pool', () => {
  const pool = stockPool({ fh6: FH6, specs: SPECS, board: CARS });
  const a = deal(pool, 1234, { mode: 'daily', date: '2026-11-28', classWeights: classWeights(CARS) });
  assert.deepEqual(deal(pool.slice().reverse(), 1234, { mode: 'daily', date: '2026-11-28', classWeights: classWeights(CARS) }), a);
});

// ---------- over HTTP ----------

const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
const close = (srv) => new Promise((r) => srv.close(r));
function req(port, urlPath, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const r = http.request({ host: '127.0.0.1', port, path: urlPath, method, headers: { host: `127.0.0.1:${port}`, ...(data ? { 'content-type': 'application/json' } : {}), ...headers } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, json, text });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}
const H = { 'x-garage': '1' };
let dir, store, server, port, fetches;

before(async () => {
  dir = await tmpDir();
  store = await new Store(path.join(dir, 'garage.json')).load();
  fetches = [];
  const fakeFetch = async (url, init) => { fetches.push([url, init.headers['user-agent']]); return { ok: true, status: 200, text: async () => SAMPLE }; };
  const board = createBoard(() => loadBoard({ url: null, file: FIXTURE }), { ttlMs: 0 });
  server = testServer({ store, board, tune: () => loadTuneLib(path.join(dir, 'none.mjs')), today: () => '2026-11-28', fh6File: path.join(dir, 'fh6-cars.json'), fh6Fetch: fakeFetch });
  port = await listen(server);
});
after(() => close(server));

test('HTTP: From stock with nothing entered explains itself; stock-spec writes need the header and are validated', async () => {
  const empty = await req(port, '/api/deal?mode=free&game=stock&seed=5');
  assert.equal(empty.status, 409);
  assert.equal(empty.json.code, 'no-stock-cars');
  assert.match(empty.json.error, /No cars with stock specs yet/);
  assert.equal((await req(port, '/api/stock-specs', { method: 'POST', body: { car: 'X', stockPi: 600, drivetrain: 'RWD' } })).status, 403);
  const bad = await req(port, '/api/stock-specs', { method: 'POST', headers: H, body: { car: 'X', stockPi: 650, stockClass: 'S2', drivetrain: 'RWD' } });
  assert.equal(bad.status, 400);
  assert.match(bad.json.error, /650 PI is class A/);
  const st = await req(port, '/api/status');
  assert.equal(st.json.stock.specs, 0);
  assert.equal(st.json.stock.fh6.available, false);
  assert.equal(st.json.stock.boardMissing, CARS.length);
});

test('HTTP: board cars to fill in, the spec form, then the same hand with the car ready to build', async () => {
  const q = '/api/deal?mode=free&game=stock&seed=31&board=1';
  const d1 = (await req(port, q)).json.deal;
  const gap = d1.hand.find((c) => c.needsSpecs);
  assert.ok(gap);
  const early = await req(port, '/api/drafts', { method: 'POST', headers: H, body: { mode: 'free', game: 'stock', seed: 31, opts: { board: true }, car: gap.car, choices: {} } });
  assert.equal(early.status, 409);
  assert.match(early.json.error, /Fill in the stock specs/);
  const saved = await req(port, '/api/stock-specs', { method: 'POST', headers: H, body: { car: gap.car, stockPi: d1.cap.pi - 90, drivetrain: 'RWD' } });
  assert.equal(saved.status, 200, saved.text);
  const d2 = (await req(port, q)).json.deal;
  assert.deepEqual(d2.hand.map((c) => c.key), d1.hand.map((c) => c.key));
  const car = d2.hand.find((c) => c.key === gap.key);
  assert.equal(car.basePi, d1.cap.pi - 90);
  const plan = cheapestBuild(car, d2.cap.pi - 20, d2.cap.pi);
  const r = await req(port, '/api/drafts', { method: 'POST', headers: H, body: { mode: 'free', game: 'stock', seed: 31, opts: { board: true }, car: car.car, choices: plan.choices } });
  assert.equal(r.status, 201, r.text);
  assert.equal(r.json.draft.game, 'stock');
  assert.equal(r.json.draft.build.pi, plan.pi);
  assert.equal(r.json.draft.prediction.anchored, undefined, 'From stock uses the plain curve');
  const list = (await req(port, '/api/stock-specs')).json;
  assert.equal(list.specs.length, 1);
  assert.equal(list.specs[0].onBoard, true);
  assert.equal(list.missing.length, CARS.length - 1);
  const del = await req(port, `/api/stock-specs?car=${encodeURIComponent(gap.car)}`, { method: 'DELETE', headers: H });
  assert.equal(del.status, 200, del.text);
});

test('HTTP: "Get the FH6 car list" fetches once, saves it, and From-stock deals come from it', async () => {
  assert.equal((await req(port, '/api/fh6/import', { method: 'POST', body: {} })).status, 403, 'needs the write header');
  assert.equal(fetches.length, 0);
  const imp = await req(port, '/api/fh6/import', { method: 'POST', headers: H, body: {} });
  assert.equal(imp.status, 200, imp.text);
  assert.equal(imp.json.count, 6);
  assert.equal(imp.json.counts.skipped, 4);
  assert.deepEqual(fetches, [[FH6_URLS[0], FH6_USER_AGENT]]);
  const meta = (await req(port, '/api/fh6?q=fjord')).json;
  assert.equal(meta.available, true);
  assert.equal(meta.matches[0].name, '2024 Fjord Polar R');
  assert.ok(meta.facets.countries.length >= 5);
  // A saved page works too, and junk changes nothing.
  const file = await req(port, '/api/fh6/import', { method: 'POST', headers: H, body: { html: SAMPLE, name: 'fh6cars.html' } });
  assert.equal(file.json.source, 'file: fh6cars.html');
  const junk = await req(port, '/api/fh6/import', { method: 'POST', headers: H, body: { html: '<p>Access denied</p>' } });
  assert.equal(junk.status, 422);
  assert.equal((await req(port, '/api/fh6')).json.count, 6);
  assert.equal(fetches.length, 1, 'still only one request to the site');
});

test('HTTP: re-spec and From-stock dailies are separate, each the same all day', async () => {
  // Enough stock cars for a daily: specs for a dozen S2 board cars.
  for (const s of Object.values(SPECS)) await req(port, '/api/stock-specs', { method: 'POST', headers: H, body: s });
  const rs1 = (await req(port, '/api/deal?mode=daily')).json;
  const rs2 = (await req(port, '/api/deal?mode=daily&game=respec')).json;
  const st1 = (await req(port, '/api/deal?mode=daily&game=stock')).json;
  const st2 = (await req(port, '/api/deal?mode=daily&game=stock')).json;
  assert.deepEqual(rs1.deal, rs2.deal, 're-spec is the default');
  assert.deepEqual(st1.deal, st2.deal);
  assert.equal(rs1.deal.game, 'respec');
  assert.equal(st1.deal.game, 'stock');
  // Playing the re-spec daily doesn't use up the From-stock one.
  const car = rs1.deal.hand[0];
  const plan = cheapestBuild(car, car.target.min, car.target.pi);
  assert.equal((await req(port, '/api/drafts', { method: 'POST', headers: H, body: { mode: 'daily', date: '2026-11-28', car: car.car, choices: plan.choices } })).status, 201);
  assert.ok((await req(port, '/api/deal?mode=daily')).json.played);
  assert.equal((await req(port, '/api/deal?mode=daily&game=stock')).json.played, null);
  const status = (await req(port, '/api/status')).json;
  assert.ok(status.dailyPlayed.respec);
  assert.equal(status.dailyPlayed.stock, null);
  // The mode picker is remembered on the server.
  assert.equal((await req(port, '/api/settings', { method: 'PUT', headers: H, body: { game: 'stock' } })).json.settings.game, 'stock');
});

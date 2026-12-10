// The calling record on the History page: how the model's calls have held up against your real runs.
import { DEAD_URL } from './fixtures/no-real-apps.mjs'; // never a real app or the internet
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { callRecord, bandVerdict, leanVerdict, BAND_AIM, RECORD_MIN_RUNS, RECENT_RUNS, GRADES } from '../lib/achievements.mjs';
import { createBoard } from '../server.mjs';
import { Store } from '../lib/store.mjs';
import { loadBoard } from '../lib/matsumi.mjs';
import { cheapestBuild } from '../lib/garage.mjs';
import { testServer } from './fixtures/test-server.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(HERE, 'fixtures', 'runs.json');
const ROOT = path.join(HERE, '..');

/** A finished draft: `delta` is real − predicted in ms, the band is ±2 s unless given. */
let n = 0;
const run = (delta, { band = 2000, game = 'respec', car = `Car ${n + 1}`, grade, accuracy = 50 } = {}) => {
  n += 1;
  const off = Math.abs(delta);
  return {
    id: `d${n}`,
    game,
    car: { car },
    prediction: { ms: 140_000, bandMs: band },
    result: {
      at: `2026-12-${String(n).padStart(2, '0')}T12:00:00.000Z`,
      deltaMs: delta,
      beat: delta < 0,
      accuracy,
      grade: grade ?? (off <= 250 ? 'BULLSEYE' : off <= band ? 'IN THE BAND' : off <= 2 * band ? 'CLOSE' : 'WAY OFF'),
    },
  };
};
const waiting = (game = 'respec') => ({ id: `w${++n}`, game, car: { car: 'Not run' }, prediction: { ms: 140_000, bandMs: 2000 }, result: null });

test('no runs yet: an empty record that says how to start one', () => {
  for (const input of [[], undefined, null, [waiting(), waiting('stock')]]) {
    const r = callRecord(input);
    assert.equal(r.runs, 0);
    assert.equal(r.inBandRate, null);
    assert.equal(r.typicalMissMs, null);
    assert.equal(r.avgAccuracy, null);
    assert.equal(r.bestCall, null);
    assert.deepEqual(r.recent, []);
    assert.deepEqual(r.byGame, { respec: null, stock: null });
    assert.deepEqual(Object.keys(r.grades), GRADES);
    assert.match(r.verdict, /No real times logged yet/);
    assert.equal(r.lean, '');
  }
  assert.equal(callRecord([waiting(), waiting('stock')]).waiting, 2);
});

test('the numbers: in the band, beat rate, typical miss (median), accuracy and lean', () => {
  const drafts = [run(-1500, { accuracy: 80 }), run(500, { accuracy: 60 }), run(3000, { accuracy: 10 }), run(-100, { accuracy: 98 }), waiting()];
  const r = callRecord(drafts);
  assert.equal(r.runs, 4);
  assert.equal(r.waiting, 1);
  assert.equal(r.inBand, 3, '−1.5, +0.5 and −0.1 are inside ±2 s; +3.0 is not');
  assert.equal(r.inBandRate, 0.75);
  assert.equal(r.beat, 2);
  assert.equal(r.beatRate, 0.5);
  assert.equal(r.typicalMissMs, 1000, 'median of 100, 500, 1500, 3000');
  assert.equal(r.avgAccuracy, 62);
  assert.equal(r.leanMs, 200, 'median of −1500, −100, 500, 3000');
  assert.deepEqual(r.grades, { BULLSEYE: 1, 'IN THE BAND': 2, CLOSE: 1, 'WAY OFF': 0 });
  assert.deepEqual(r.bestCall, { id: drafts[3].id, car: drafts[3].car.car, game: 'respec', deltaMs: -100, grade: 'BULLSEYE' });
});

test('in the band is judged on each draft\'s own band, not the saved grade', () => {
  // An old result saved without a grade still counts on its band.
  const r = callRecord([run(2500, { band: 3000, grade: 'odd' }), run(2500, { band: 2000 })]);
  assert.equal(r.inBand, 1);
  assert.deepEqual(r.grades, { BULLSEYE: 0, 'IN THE BAND': 0, CLOSE: 1, 'WAY OFF': 0 }, 'an unknown grade is left out of the spread');
});

test('the verdict on the band: early days, honest, too tight, playing safe', () => {
  assert.equal(RECORD_MIN_RUNS, 5);
  assert.equal(BAND_AIM, 0.8);
  assert.match(bandVerdict({ runs: 1, inBand: 1 }), /^Early days: 1 of 1 run inside the band so far\. It aims for 8 in 10, and needs 5 runs/);
  assert.match(bandVerdict({ runs: 4, inBand: 0 }), /^Early days: 0 of 4 runs/);
  assert.match(bandVerdict({ runs: 10, inBand: 8 }), /^The band is honest: 8 of 10 runs landed inside it/);
  assert.match(bandVerdict({ runs: 10, inBand: 7 }), /^The band is honest/, '70% is still within 10 points of the aim');
  assert.match(bandVerdict({ runs: 10, inBand: 9 }), /^The band is honest/);
  assert.match(bandVerdict({ runs: 10, inBand: 6 }), /^The band is too tight for you: 6 of 10/);
  assert.match(bandVerdict({ runs: 10, inBand: 10 }), /^The band is playing safe: 10 of 10 .* so it could be tighter\.$/);
});

test('the lean: only said once there are enough runs, and plainly', () => {
  assert.equal(leanVerdict({ runs: 4, leanMs: -3000 }), '', 'too early to say');
  assert.equal(leanVerdict({ runs: 5, leanMs: -800 }), 'It calls you slow: you typically run 0.8 s quicker than predicted.');
  assert.equal(leanVerdict({ runs: 5, leanMs: 1240 }), 'It calls you quick: you typically run 1.2 s slower than predicted.');
  assert.match(leanVerdict({ runs: 5, leanMs: 499 }), /^No real lean/);
  assert.match(leanVerdict({ runs: 5, leanMs: -499 }), /^No real lean/);
  const r = callRecord([run(-900), run(-700), run(-1200), run(-600), run(400)]);
  assert.equal(r.lean, 'It calls you slow: you typically run 0.7 s quicker than predicted.');
  assert.match(r.verdict, /^The band is honest: 5 of 5|^The band is playing safe: 5 of 5/);
});

test('recent form: the last 10 in the order they were run, oldest first', () => {
  const drafts = Array.from({ length: 13 }, (_, i) => run((i % 2 ? 1 : -1) * (i + 1) * 100));
  const shuffled = drafts.slice().reverse(); // the API lists newest first
  const r = callRecord(shuffled);
  assert.equal(RECENT_RUNS, 10);
  assert.equal(r.recent.length, 10);
  assert.deepEqual(r.recent.map((x) => x.id), drafts.slice(3).map((d) => d.id));
  assert.deepEqual(r.recent[0], { id: drafts[3].id, car: drafts[3].car.car, deltaMs: 400, bandMs: 2000, grade: 'IN THE BAND', beat: false });
  assert.equal(r.runs, 13, 'the totals still cover every run');
});

test('split by game: Re-spec and From stock each get their own tally', () => {
  const r = callRecord([run(-300, { game: 'respec' }), run(500, { game: 'respec' }), run(4500, { game: 'stock', band: 5000 }), { ...run(100), game: undefined }]);
  assert.equal(r.runs, 4, 'a classic draft (no game) counts in the total');
  assert.equal(r.byGame.respec.runs, 2);
  assert.equal(r.byGame.respec.inBand, 2);
  assert.equal(r.byGame.respec.typicalMissMs, 400);
  assert.equal(r.byGame.stock.runs, 1);
  assert.equal(r.byGame.stock.inBand, 1);
  assert.equal(callRecord([run(1)]).byGame.stock, null);
});

test('drafts with a broken result are skipped, not counted as misses', () => {
  const broken = [{ id: 'x', result: { deltaMs: 'fast' }, prediction: { bandMs: 2000 } }, { id: 'y', result: { deltaMs: 100 } }, null];
  const r = callRecord([...broken, run(-200)]);
  assert.equal(r.runs, 1);
  assert.equal(r.bestCall.deltaMs, -200);
});

// ---------- over HTTP: GET /api/drafts carries the record ----------

const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
const close = (srv) => new Promise((r) => srv.close(r));
function req(port, urlPath, { method = 'GET', body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const r = http.request({ host: '127.0.0.1', port, path: urlPath, method, headers: { host: `127.0.0.1:${port}`, 'x-garage': '1', ...(data ? { 'content-type': 'application/json' } : {}) } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null') }));
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

test('GET /api/drafts: the record covers your runs and leaves a given-up daily out', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'garage-record-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = await new Store(path.join(dir, 'garage.json')).load();
  // Matsumi is the dead URL, so the board is read from the fixture file.
  const board = createBoard(() => loadBoard({ url: DEAD_URL, file: FIXTURE }), { ttlMs: 0 });
  const server = testServer({ store, board, today: () => '2026-12-10', tune: async () => ({ available: false, reason: 'Not in this test.' }), fh6File: path.join(dir, 'fh6-cars.json') });
  const port = await listen(server);
  t.after(() => close(server));

  const empty = (await req(port, '/api/drafts')).json;
  assert.equal(empty.record.runs, 0);
  assert.match(empty.record.verdict, /No real times logged yet/);

  const lockIn = async (mode, seed) => {
    const q = mode === 'daily' ? '/api/deal?mode=daily' : `/api/deal?mode=free&seed=${seed}`;
    const d = (await req(port, q)).json.deal;
    const car = d.hand[0];
    const plan = cheapestBuild(car, car.target.min, car.target.pi);
    const r = await req(port, '/api/drafts', { method: 'POST', body: { mode, seed: d.seed, date: d.date, game: 'respec', car: car.car, choices: plan.choices } });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    return r.json.draft;
  };
  const logTime = async (d, deltaMs) => {
    const r = await req(port, `/api/drafts/${d.id}/result`, { method: 'POST', body: { time: ((d.prediction.ms + deltaMs) / 1000).toFixed(3) } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
  };

  const a = await lockIn('free', 11);
  const b = await lockIn('free', 22);
  await lockIn('free', 44); // locked in, never run
  const daily = await lockIn('daily');
  await logTime(a, -100);
  await logTime(b, 2 * b.prediction.bandMs + 1000); // way off
  await logTime(daily, -200);

  let rec = (await req(port, '/api/drafts')).json.record;
  assert.equal(rec.runs, 3);
  assert.equal(rec.waiting, 1);
  assert.equal(rec.inBand, 2);
  assert.equal(rec.grades['WAY OFF'], 1);
  assert.equal(rec.bestCall.id, a.id);
  assert.equal(rec.byGame.respec.runs, 3);
  assert.deepEqual(rec.recent.map((x) => x.id), [a.id, b.id, daily.id]);
  assert.match(rec.verdict, /^Early days: 2 of 3 runs/);

  // Give the daily up: it leaves your history, so it leaves the record too.
  assert.equal((await req(port, `/api/drafts/${daily.id}`, { method: 'DELETE' })).json.givenUp, true);
  rec = (await req(port, '/api/drafts')).json.record;
  assert.equal(rec.runs, 2);
  assert.deepEqual(rec.recent.map((x) => x.id), [a.id, b.id]);
});

// ---------- the History page ----------

const css = await fs.readFile(path.join(ROOT, 'public', 'app.css'), 'utf8');
const js = await fs.readFile(path.join(ROOT, 'public', 'app.js'), 'utf8');
const historySection = js.slice(js.indexOf('// ---------- history ----------'), js.indexOf('// ---------- trophies ----------'));

/** The body of the last `@media (max-width: 560px)` block. */
function phoneRules() {
  const at = css.lastIndexOf('@media (max-width: 560px)');
  let depth = 0;
  for (let i = css.indexOf('{', at); i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) return css.slice(at, i);
  }
  throw new Error('unclosed @media block');
}

test('History shows the record and filters by game or not run yet, remembered between visits', () => {
  assert.ok(historySection.length > 0);
  assert.match(historySection, /recordPanel\(callRecord\(shown\), filter\)/);
  assert.match(historySection, /\[\['all', 'All'\], \['respec', 'Re-spec'\], \['stock', 'From stock'\], \['waiting', 'Not run yet'\]\]/);
  assert.match(historySection, /role: 'radiogroup', 'aria-label': 'Show drafts'/);
  assert.match(historySection, /store\.set\(HISTORY_KEY, id\)/);
  assert.match(historySection, /'aria-labelledby': 'record-title'/);
});

test('History rows: the car is a real link and trophies have names a screen reader can read', () => {
  assert.match(historySection, /h\('a', \{ class: 'row-link', href, text: d\.car\.car \}\)/);
  assert.doesNotMatch(historySection, /tabindex: '0'/, 'no focusable table rows that only answer Enter');
  assert.match(historySection, /h\('span', \{ 'aria-hidden': 'true', text: trophies\.map\(\(a\) => a\.icon\)/);
  assert.match(historySection, /h\('span', \{ class: 'visually-hidden', text: trophies\.map\(\(a\) => a\.title\)/);
  // Recent form bars say what they show, not just their colour.
  assert.match(historySection, /class: 'visually-hidden', text: `\$\{r\.car\}: \$\{formatDelta\(r\.deltaMs\)\}/);
});

test('History on a phone: each draft stacks, and predicted, real and the gap stay on screen', () => {
  const phone = phoneRules();
  assert.match(phone, /\.drafts-table tr\.row \{ display: flex; flex-wrap: wrap;/);
  assert.match(phone, /\.drafts-table td\[data-label\]::before \{ content: attr\(data-label\);/);
  assert.doesNotMatch(phone, /nth-child\(9\) \{ display: none/, 'the Δ column is never hidden');
  assert.doesNotMatch(phone, /td\.h-(predicted|real|delta) \{ display: none/);
  for (const label of ['Predicted', 'Real', 'Δ']) assert.match(historySection, new RegExp(`'data-label': '${label}'`));
  // The cells use their own h- classes: `.delta` is the big result number elsewhere.
  assert.match(historySection, /class: 'h-delta'/);
});

test('the run page names the real "Called it" rule, not "to the tenth"', () => {
  assert.doesNotMatch(js, /nail it to the tenth/);
  assert.match(js, /land within 0\.25 s of it/);
});

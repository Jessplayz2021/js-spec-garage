// A build's real in-game PI (js-spec-idm#90): checking the number, staleness on every kind of
// change, the build and cap checks using it, the Data Out offer, the real-vs-predicted pairs, and
// the routes (PC-only writes, a read-only phone). The board is the fixture file (no Matsumi), the
// telemetry recorder is fed packets directly (no socket), and every request goes to 127.0.0.1.
import './fixtures/no-real-apps.mjs'; // never a real app or the internet
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  validateRealPi, buildFingerprint, sameFingerprint, realPiState, makeRealPi, applyRealPi, draftWithRealPi, lockInPi, draftAtLockIn,
  checkChoiceReal, telemetryOffer, gapLine, fittedList, makePair, addPair, pairsByCar, TELEMETRY_WINDOW_MS,
} from '../lib/realpi.mjs';
import { computeBuild, checkChoice, lockProblem, resolveOptions, normaliseChoices, stockChoices, cheapestBuild } from '../lib/garage.mjs';
import { matsumiRunFor, loadBoard } from '../lib/matsumi.mjs';
import { earnedAchievements } from '../lib/achievements.mjs';
import { classForPi } from '../lib/classes.mjs';
import { Store } from '../lib/store.mjs';
import { Capture } from '../lib/capture.mjs';
import { TelemetryRecorder } from '../lib/telemetry-udp.mjs';
import { createBoard } from '../server.mjs';
import { testServer } from './fixtures/test-server.mjs';
import { loadTuneLib } from '../lib/tunebridge.mjs';
import { parseRemote } from '../lib/remote.mjs';
import { dashPacket } from './fixtures/dataout.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(HERE, 'fixtures', 'runs.json');
const AT = '2026-12-02T12:00:00.000Z';

/** A From-stock car: stock 700 PI, RWD, naturally aspirated. */
const CAR = Object.freeze({ key: 'test car', car: 'Test Car', game: 'stock', basePi: 700, baseClass: 'A', hp: 300, kg: 1400, frontPct: 52, drivetrain: 'RWD', aspiration: 'na' });
const LIMITS = Object.freeze({ budget: 200_000, capPi: 800 });
const record = (car, choices, pi, extra = {}) => makeRealPi({ car, choices, pi, source: 'manual', at: AT, predictedPi: computeBuild(car, choices).pi, ...extra });

// ---------- checking the number ----------

test('real PI: a whole number from 100 to 999, typed or sent as a number', () => {
  for (const [pi, cls] of [[100, 'D'], [400, 'D'], [401, 'C'], [600, 'B'], [700, 'A'], [701, 'S1'], [800, 'S1'], [801, 'S2'], [803, 'S2'], [900, 'S2'], [901, 'R'], [998, 'R'], [999, 'X']]) {
    assert.deepEqual(validateRealPi({ pi }), { ok: true, pi, cls }, String(pi));
    assert.deepEqual(validateRealPi({ pi: ` ${pi} ` }), { ok: true, pi, cls }, `"${pi}"`);
  }
  for (const pi of [99, 1000, 0, -5, 800.5, '800.5', '8e2', 'abc', '', ' ', null, undefined, true, [803], { pi: 803 }, '0803x', NaN, Infinity]) {
    const v = validateRealPi({ pi });
    assert.equal(v.ok, false, JSON.stringify(pi));
    assert.match(v.error, /100 to 999/);
  }
  assert.equal(validateRealPi(null).ok, false);
});

test('real PI: a class given with it must be the class that PI is in', () => {
  assert.deepEqual(validateRealPi({ pi: 803, cls: 'S2' }), { ok: true, pi: 803, cls: 'S2' });
  assert.deepEqual(validateRealPi({ pi: 803, cls: 's2' }), { ok: true, pi: 803, cls: 'S2' });
  assert.deepEqual(validateRealPi({ pi: 800, cls: 'S1' }), { ok: true, pi: 800, cls: 'S1' });
  assert.deepEqual(validateRealPi({ pi: 803, cls: '' }), { ok: true, pi: 803, cls: 'S2' });
  assert.match(validateRealPi({ pi: 801, cls: 'S1' }).error, /801 is S2 in the game, not S1/);
  assert.match(validateRealPi({ pi: 800, cls: 'S2' }).error, /800 is S1/);
  assert.match(validateRealPi({ pi: 999, cls: 'R' }).error, /999 is X/);
  assert.match(validateRealPi({ pi: 803, cls: 'Z' }).error, /isn't one of/);
});

// ---------- staleness: every kind of change ----------

test('staleness: the same build is current, however its choices are written', () => {
  const choices = { engine: 'race', weight: 'sport' };
  const rec = record(CAR, choices, 803);
  assert.equal(realPiState(rec, CAR, choices), 'current');
  assert.equal(realPiState(rec, CAR, { ...normaliseChoices(CAR, choices) }), 'current');
  assert.equal(realPiState(rec, { ...CAR }, { weight: 'sport', engine: 'race', bogus: 'x' }), 'current');
  assert.equal(realPiState(null, CAR, choices), 'none');
  assert.equal(realPiState({ pi: 'x' }, CAR, choices), 'none');
  assert.ok(sameFingerprint(rec.for, buildFingerprint(CAR, choices)));
});

test('staleness: changing any option of any part makes it stale', () => {
  const start = stockChoices();
  const rec = record(CAR, start, 720);
  let changes = 0;
  for (const cat of resolveOptions(CAR)) {
    for (const o of cat.options) {
      if (o.id === start[cat.id]) continue;
      const next = { ...start, [cat.id]: o.id };
      assert.equal(realPiState(rec, CAR, next), 'stale', `${cat.id} -> ${o.id}`);
      changes++;
    }
  }
  assert.ok(changes >= 20, `${changes} changes checked`);
  // Even a change that keeps Garage's PI the same (a 0 PI swap) is a different build.
  const zero = resolveOptions(CAR).flatMap((c) => c.options.filter((o) => o.id !== 'stock' && o.pi === 0).map((o) => [c.id, o.id]));
  for (const [cat, opt] of zero) assert.equal(realPiState(rec, CAR, { ...start, [cat]: opt }), 'stale', `${cat} ${opt}`);
});

test('staleness: the car, its drivetrain, its stock PI or its aspiration changing also counts', () => {
  const choices = { engine: 'sport' };
  const rec = record(CAR, choices, 750);
  assert.equal(realPiState(rec, { ...CAR, car: 'Another Car', key: 'another car' }, choices), 'other');
  assert.equal(realPiState(rec, { ...CAR, drivetrain: 'AWD' }, choices), 'stale'); // stock specs corrected
  assert.equal(realPiState(rec, { ...CAR, basePi: 705 }, choices), 'stale');
  assert.equal(realPiState(rec, { ...CAR, aspiration: 'turbo' }, choices), 'stale');
  // A drivetrain swap is a part like any other.
  assert.equal(realPiState(rec, CAR, { ...choices, drivetrain: 'awd' }), 'stale');
  // A car name only differing in case and spaces is the same car.
  assert.equal(realPiState(rec, { ...CAR, car: '  test   CAR ' }, choices), 'current');
});

test('staleness sticks: changing the part back does not make an old reading current again', () => {
  const choices = { engine: 'sport' };
  const rec = { ...record(CAR, choices, 750), staleAt: '2026-12-02T12:01:00.000Z' };
  assert.equal(realPiState(rec, CAR, choices), 'stale');
  // A stale reading drives nothing: the build is Garage's prediction, unchanged.
  const pred = computeBuild(CAR, choices, LIMITS);
  const shown = applyRealPi(pred, rec, realPiState(rec, CAR, choices));
  assert.equal(shown.pi, pred.pi);
  assert.equal(shown.piSource, 'garage');
  assert.equal(shown.piClass, pred.piClass);
  // ...and so do the cap checks.
  for (const cat of resolveOptions(CAR)) {
    for (const o of cat.options) {
      const a = checkChoice(CAR, choices, cat.id, o.id, LIMITS);
      const b = checkChoiceReal(CAR, choices, cat.id, o.id, LIMITS, rec, 'stale');
      assert.deepEqual(b, a, `${cat.id} ${o.id}`);
    }
  }
});

test('the store: marking stale sticks, and only for the reading the page saw', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'garage-realpi-store-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = await new Store(path.join(dir, 'garage.json')).load();
  assert.equal(await store.markBenchStale(), null);
  const rec = record(CAR, {}, 720, { pairId: 'p1' });
  await store.setRealPi({ record: rec, pair: makePair({ id: 'p1', car: CAR, choices: {}, game: 'stock', rec }) });
  assert.equal((await store.markBenchStale('some-older-reading')).staleAt, null);
  const stale = await store.markBenchStale(rec.at);
  assert.ok(stale.staleAt);
  assert.equal((await store.markBenchStale(rec.at)).staleAt, stale.staleAt);
  // It survives a restart, and so do the pairs.
  const again = await new Store(path.join(dir, 'garage.json')).load();
  assert.equal(again.bench.staleAt, stale.staleAt);
  assert.equal(realPiState(again.bench, CAR, {}), 'stale');
  assert.equal(again.piPairs.length, 1);
  // Clearing it keeps the pair but marks it cleared; clearing nothing is a 404.
  await again.clearRealPi();
  assert.equal(again.bench, null);
  assert.ok(again.piPairs[0].cleared);
  await assert.rejects(again.clearRealPi(), { status: 404 });
  await assert.rejects(again.setRealPi({ draftId: 'nope', record: rec }), { status: 404 });
});

// ---------- the build and the checks use it ----------

test('a current reading is the build\'s PI: class, cap, over/under and the lock-in check', () => {
  // Garage says S1 800 on an S1 800 cap; the game says S2 803.
  const choices = { engine: 'race', weight: 'race', compound: 'semi' };
  const car = { ...CAR, basePi: 800 - computeBuild({ ...CAR }, choices).pi + 700 };
  const pred = computeBuild(car, choices, LIMITS);
  assert.equal(pred.pi, 800);
  assert.equal(lockProblem(pred), '');
  const rec = record(car, choices, 803);
  const shown = applyRealPi(pred, rec, realPiState(rec, car, choices));
  assert.equal(shown.pi, 803);
  assert.equal(shown.piClass, 'S2');
  assert.equal(shown.piSource, 'game');
  assert.equal(shown.predictedPi, 800);
  assert.equal(shown.predictedClass, 'S1');
  assert.equal(shown.piGap, 3);
  assert.equal(shown.overPi, 3);
  assert.equal(shown.piLeft, -3);
  assert.equal(shown.ok, false);
  assert.equal(lockProblem(shown), '3 PI over the 800 cap.');
  assert.equal(gapLine(rec), 'Game 803 · Garage said 800 (+3)');
  assert.equal(gapLine(record(car, choices, 797)), 'Game 797 · Garage said 800 (−3)');
  assert.equal(gapLine(record(car, choices, 800)), 'Game 800 · Garage said 800 (±0)');
  // Power, weight and the rest are never touched.
  for (const k of ['hp', 'kg', 'pw', 'pwRatio', 'credits', 'bite', 'rotation', 'js', 'parts']) assert.deepEqual(shown[k], pred[k], k);
  // Under the cap by the game's number: fine to lock in.
  const under = applyRealPi(pred, record(car, choices, 797), 'current');
  assert.equal(under.ok, true);
  assert.equal(lockProblem(under), '');
});

test('a re-spec: the game\'s number against the target window, and the change from the build', () => {
  const car = { ...CAR, game: 'respec', fitted: { ...stockChoices(), engine: 'race' }, currentPi: 760, target: { cls: 'A', min: 601, pi: 700, label: 'A 700', dir: 'down' } };
  const limits = { budget: 50_000, capPi: 700, floorPi: 601 };
  const choices = { ...car.fitted, engine: 'stock' };
  const pred = computeBuild(car, choices, limits);
  const low = applyRealPi(pred, record(car, choices, 598), 'current');
  assert.equal(low.underPi, 3);
  assert.equal(low.piChange, 598 - 760);
  assert.match(lockProblem(low, car.target), /3 PI short of A \(needs 601\+\)/);
  const high = applyRealPi(pred, record(car, choices, 702), 'current');
  assert.match(lockProblem(high, car.target), /Still 2 PI over the A 700 target/);
});

test('cap checks for further changes use the game\'s PI plus the part\'s predicted change, as an estimate', () => {
  const choices = stockChoices();
  const race = resolveOptions(CAR).find((c) => c.id === 'engine').options.find((o) => o.id === 'race');
  assert.ok(race.pi > 0);
  // Garage says it fits (700 + race), but the game already says more than Garage: the estimate busts.
  assert.equal(checkChoice(CAR, choices, 'engine', 'race', LIMITS).ok, true);
  const high = record(CAR, choices, LIMITS.capPi - race.pi + 1);
  const refused = checkChoiceReal(CAR, choices, 'engine', 'race', LIMITS, high, 'current');
  assert.equal(refused.ok, false);
  assert.equal(refused.limit, 'pi');
  assert.deepEqual(refused.estimate, { pi: LIMITS.capPi + 1, cls: 'S2', from: high.pi, delta: race.pi, over: 1 });
  assert.match(refused.reason, /about 1 PI over the 800 cap \(an estimate: the game's \d+ \+\d+ for this part\)/);
  // Exactly on the cap is fine.
  const onCap = checkChoiceReal(CAR, choices, 'engine', 'race', LIMITS, record(CAR, choices, LIMITS.capPi - race.pi), 'current');
  assert.equal(onCap.ok, true);
  assert.equal(onCap.estimate.pi, 800);

  // The other way: Garage would refuse it, but the game says the car is lower, so the estimate fits.
  const car = { ...CAR, basePi: LIMITS.capPi - race.pi + 5 };
  assert.equal(checkChoice(car, choices, 'engine', 'race', LIMITS).ok, false);
  const low = record(car, choices, car.basePi - 20);
  const allowed = checkChoiceReal(car, choices, 'engine', 'race', LIMITS, low, 'current');
  assert.equal(allowed.ok, true);
  assert.equal(allowed.estimate.pi, car.basePi - 20 + race.pi);

  // Taking PI off is never refused for PI, even over the cap.
  const over = record(CAR, { engine: 'race' }, 850);
  assert.equal(checkChoiceReal(CAR, { engine: 'race' }, 'engine', 'stock', LIMITS, over, 'current').ok, true);
  const adds = checkChoiceReal(CAR, { engine: 'race' }, 'weight', 'race', LIMITS, over, 'current');
  assert.equal(adds.ok, false);
  assert.match(adds.reason, /still 50 over the 800 target/);
  // Budget refusals are the same as ever.
  const poor = { budget: 100, capPi: 800 };
  assert.deepEqual(checkChoiceReal(CAR, choices, 'engine', 'race', poor, high, 'current'), checkChoice(CAR, choices, 'engine', 'race', poor));
});

test('a draft shows the game\'s PI wherever it\'s displayed: class, PI, Garage\'s figure beside it', () => {
  const choices = { engine: 'race' };
  const build = computeBuild(CAR, choices, LIMITS);
  const d = {
    id: 'd1', mode: 'free', game: 'stock', date: '2026-12-02', car: CAR, choices: build.choices, build, budget: LIMITS.budget,
    cap: { cls: 'S1', pi: 800, min: 701, label: 'S1 800' }, prediction: { ms: 140_000, bandMs: 2000 }, result: { realMs: 139_000, date: '2026-12-02' },
  };
  assert.equal(draftWithRealPi(d), d); // no reading: unchanged
  const withReal = { ...d, realPi: record(CAR, build.choices, build.pi + 4) };
  const shown = draftWithRealPi(withReal);
  assert.equal(shown.realPiState, 'current');
  assert.equal(shown.build.pi, build.pi + 4);
  assert.equal(shown.build.predictedPi, build.pi);
});

test('scoring uses the PI known at lock-in: a later real PI is shown but can\'t change class or trophies (js-spec-idm#94)', () => {
  // Garage's 785 S1, 15 under the 800 cap: no "PI miser" (it needs 20+ left).
  const choices = cheapestBuild(CAR, 785, 800).choices;
  const build = computeBuild(CAR, choices, LIMITS);
  assert.equal(build.pi, 785);
  const base = {
    id: 'd1', mode: 'free', game: 'stock', date: '2026-12-02', createdAt: '2026-12-02T12:00:00.000Z', car: CAR, choices: build.choices, build,
    budget: LIMITS.budget, cap: { cls: 'S1', pi: 800, min: 701, label: 'S1 800' }, prediction: { ms: 140_000, bandMs: 2000 },
    result: { realMs: 135_000, date: '2026-12-02' },
  };
  const score = { beat: true, inBand: false, deltaMs: -5000 };
  const earned = (draft) => earnedAchievements({ draft, score, realMs: 135_000, board: {}, streak: 1, priorResults: 1 });

  // Locked in on Garage's number, then the game's 690 (A) typed onto the draft afterwards.
  const later = { ...base, lockInPi: { pi: 785, cls: 'S1', source: 'garage', at: null }, realPi: record(CAR, build.choices, 690, { at: '2026-12-02T12:05:00.000Z' }) };
  assert.equal(draftWithRealPi(later).build.piClass, 'A', 'still shown on the draft');
  assert.ok(earned(draftWithRealPi(later)).includes('pi-miser'), 'scored with the later number it would earn a trophy');
  assert.deepEqual(lockInPi(later), { pi: 785, cls: 'S1', source: 'garage', at: null });
  const scored = draftAtLockIn(later);
  assert.equal(scored.build.pi, 785);
  assert.equal(scored.build.piClass, 'S1');
  assert.ok(!earned(scored).includes('pi-miser'));
  assert.deepEqual(earned(scored), earned(base));
  // ...and Matsumi gets the same lock-in number, not the later one.
  assert.equal(matsumiRunFor(draftWithRealPi(later)).class, 'A');
  assert.equal(matsumiRunFor(scored).pi, 785);
  assert.equal(matsumiRunFor(scored).class, 'S1');
  assert.deepEqual(matsumiRunFor(scored), matsumiRunFor(base));

  // Locked in on the game's 803 (S2), then 790 (S1) set on the draft: still scored at 803.
  const game = { ...base, lockInPi: { pi: 803, cls: 'S2', source: 'game', at: AT }, realPi: record(CAR, build.choices, 790) };
  assert.deepEqual(lockInPi(game), { pi: 803, cls: 'S2', source: 'game', at: AT });
  assert.equal(draftAtLockIn(game).build.piClass, 'S2');
  assert.equal(draftAtLockIn(game).build.pi, 803);
  assert.equal(draftAtLockIn(game).build.predictedPi, 785, 'Garage\'s figure stays beside it');
  assert.equal(matsumiRunFor(draftAtLockIn(game)).pi, 803);
  assert.equal(matsumiRunFor(draftAtLockIn(game)).class, 'S2');
  // A saved lock-in PI that makes no sense counts as Garage's.
  assert.equal(lockInPi({ ...base, lockInPi: { pi: 5000, source: 'game' } }).source, 'garage');
  assert.equal(lockInPi(base).source, 'garage', 'no reading at all');

  // Drafts locked in before lockInPi was saved: a reading from before the draft was made went with
  // it at lock-in and counts; one from after doesn't.
  const old = (at) => ({ ...base, realPi: record(CAR, build.choices, 803, { at }) });
  assert.deepEqual(lockInPi(old('2026-12-02T11:59:00.000Z')), { pi: 803, cls: 'S2', source: 'game', at: '2026-12-02T11:59:00.000Z' });
  assert.equal(lockInPi(old('2026-12-02T12:01:00.000Z')).source, 'garage');
  assert.equal(draftAtLockIn(old('2026-12-02T12:01:00.000Z')).build.piClass, 'S1');
  assert.equal(lockInPi({ ...old('2026-12-02T11:59:00.000Z'), createdAt: undefined }).source, 'garage');
});

// ---------- Data Out: offered, never filled in ----------

test('telemetry offer: this car, seen in the last 10 minutes, its class or one either side', () => {
  const now = Date.parse(AT);
  const ago = (ms) => new Date(now - ms).toISOString();
  const s = (pi, msAgo, car = 'Test Car', ordinal = 4321) => ({ ordinal, pi, carClass: '', lastSeen: ago(msAgo), car: car ? { car, source: 'linked' } : null });
  const offer = (sightings, cls = 'S1') => telemetryOffer(sightings, { car: 'test  car', cls, now });
  assert.deepEqual(offer([s(803, 60_000)]), { pi: 803, cls: 'S2', ordinal: 4321, seenAt: ago(60_000), agoMs: 60_000 });
  assert.equal(offer([s(795, 0)]).pi, 795); // same class
  assert.equal(offer([s(650, 0)]).pi, 650); // A: one below S1
  assert.equal(offer([s(905, 0)]), null); // R: two classes away
  assert.equal(offer([s(560, 0)]), null); // B: two below
  assert.equal(offer([s(803, TELEMETRY_WINDOW_MS + 1)]), null); // too old
  assert.equal(offer([s(803, TELEMETRY_WINDOW_MS)]).pi, 803);
  assert.equal(offer([s(803, -5 * 60_000)]), null); // from the future: a clock problem, not a reading
  assert.equal(offer([s(803, 0, 'Another Car')]), null);
  assert.equal(offer([s(803, 0, null)]), null); // an ordinal nobody linked
  assert.equal(offer([s(1200, 0)]), null);
  assert.equal(offer([s(803, 0)], 'Q'), null);
  assert.equal(offer([]), null);
  assert.equal(telemetryOffer(null, { car: 'x', cls: 'S1', now }), null);
  // The newest matching sighting wins.
  assert.equal(offer([s(801, 120_000), s(806, 30_000), s(799, 300_000)]).pi, 806);
  // X is next to R.
  assert.equal(offer([s(999, 0)], 'R').pi, 999);
});

// ---------- the real-vs-predicted pairs ----------

test('pairs: the parts fitted, both numbers, the gap and where it came from; grouped per car', () => {
  const choices = { engine: 'race', compound: 'semi', drivetrain: 'awd' };
  assert.deepEqual(fittedList(CAR, choices).map((p) => p.label), ['Engine: Race', 'Tyre compound: Semi-slick', 'Drivetrain swap: AWD swap']);
  assert.deepEqual(fittedList(CAR, {}), []);
  const rec = { ...record(CAR, choices, 803), source: 'telemetry' };
  const pair = makePair({ id: 'p1', car: CAR, choices, game: 'stock', rec, draftId: 'd1' });
  assert.equal(pair.predictedPi, computeBuild(CAR, choices).pi);
  assert.equal(pair.realPi, 803);
  assert.equal(pair.realCls, 'S2');
  assert.equal(pair.gap, 803 - pair.predictedPi);
  assert.equal(pair.source, 'telemetry');
  assert.equal(pair.draftId, 'd1');
  assert.equal(pair.at, AT);
  const list = [];
  for (let i = 0; i < 5; i++) addPair(list, { id: String(i) }, 3);
  assert.deepEqual(list.map((p) => p.id), ['2', '3', '4']);
  const groups = pairsByCar([
    { carKey: 'b car', car: 'B Car', at: '2026-12-01T00:00:00.000Z', gap: 4 },
    { carKey: 'a car', car: 'A Car', at: '2026-12-01T00:00:00.000Z', gap: 2 },
    { carKey: 'a car', car: 'A Car', at: '2026-12-02T00:00:00.000Z', gap: -6 },
    { carKey: 'a car', car: 'A Car', at: '2026-12-03T00:00:00.000Z', gap: 30, cleared: '2026-12-03T00:01:00.000Z' },
    null,
  ]);
  assert.deepEqual(groups.map((g) => g.car), ['A Car', 'B Car']);
  assert.deepEqual(groups[0].rows.map((r) => r.gap), [30, -6, 2]);
  assert.equal(groups[0].meanGap, -2); // the cleared one is left out
  assert.equal(pairsByCar(undefined).length, 0);
});

// ---------- over HTTP ----------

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

/** A local stand-in for Matsumi's POST /api/runs on 127.0.0.1, keeping every body it's sent. */
async function fakeMatsumi(t) {
  const received = [];
  const srv = http.createServer(async (rq, rs) => {
    const chunks = [];
    for await (const c of rq) chunks.push(c);
    if (rq.method !== 'POST' || rq.url !== '/api/runs' || rq.headers['x-matsumi'] !== '1') { rs.writeHead(404); rs.end('{}'); return; }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    received.push(body);
    rs.writeHead(201, { 'content-type': 'application/json' });
    rs.end(JSON.stringify({ run: { id: `m${received.length}`, ...body } }));
  });
  const port = await new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
  t.after(() => new Promise((r) => srv.close(r)));
  return { url: `http://127.0.0.1:${port}`, received };
}

/** A Garage on the fixture board (read from its file: no Matsumi), with capture and a phone. */
async function makeGarage(t, { matsumiUrl } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'garage-realpi-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = await new Store(path.join(dir, 'garage.json')).load();
  const clock = { now: Date.parse(AT) };
  // A recorder that is never started: packets are handed to it directly, so no socket is opened.
  const recorder = new TelemetryRecorder({ dataDir: dir, saveEveryMs: 0, now: () => clock.now });
  const capture = await new Capture({ dataDir: dir, store, platform: 'linux', home: dir, now: () => clock.now, recorder }).load();
  const board = createBoard(() => loadBoard({ url: '', file: FIXTURE }), { ttlMs: 0 });
  const remote = parseRemote({ hosts: ['pc.tailnet.ts.net'], allowedLogins: ['me@example.com'] });
  const srv = testServer({ store, board, tune: () => loadTuneLib(path.join(HERE, 'fixtures', 'fake-tune.mjs')), remote, capture, fh6File: path.join(dir, 'fh6-cars.json'), today: () => '2026-12-02', ...(matsumiUrl ? { matsumiUrl } : {}) });
  const port = await new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
  t.after(async () => { await capture.stop(); await new Promise((r) => srv.close(r)); });
  const PC = { 'x-garage': '1' };
  const PHONE = { host: `pc.tailnet.ts.net:${port}`, 'tailscale-user-login': 'me@example.com', 'x-forwarded-for': '100.64.0.9', 'x-garage': '1' };
  const deal = (await req(port, '/api/deal?mode=free&seed=4242')).json.deal;
  const car = deal.hand[0];
  const plan = cheapestBuild(car, car.target.min, car.target.pi);
  const benchBody = (choices, pi, extra = {}) => ({ mode: 'free', game: 'respec', seed: deal.seed, car: car.car, choices, pi, ...extra });
  /** Drive the car in the game for 2.1 s with Data Out on, `msAgo` before now. */
  const drive = async (pi, msAgo = 0, ordinal = 4321) => {
    const t0 = clock.now - msAgo - 2100;
    for (let at = 0; at <= 2100; at += 100) capture.recorder.handle(dashPacket({ ordinal, pi, classIndex: 4 }), t0 + at);
    await capture.recorder.flush();
  };
  return { store, capture, clock, port, PC, PHONE, deal, car, plan, benchBody, drive };
}

test('routes: the PC sets the game\'s PI on the build screen; the phone can look but not change it', async (t) => {
  const g = await makeGarage(t);
  const { port, PC, PHONE, plan } = g;
  assert.equal((await req(port, '/api/real-pi', { headers: PHONE })).json.readOnly, true);
  assert.equal((await req(port, '/api/real-pi')).json.bench, null);

  // The phone can't set, clear or mark anything stale, here or on a draft.
  for (const [method, p, body] of [
    ['PUT', '/api/real-pi', g.benchBody(plan.choices, 750)],
    ['DELETE', '/api/real-pi', undefined],
    ['POST', '/api/real-pi/stale', {}],
    ['PUT', '/api/drafts/x/real-pi', { pi: 750 }],
    ['DELETE', '/api/drafts/x/real-pi', undefined],
  ]) {
    const r = await req(port, p, { method, headers: PHONE, body });
    assert.equal(r.status, 403, `${method} ${p}`);
    assert.equal(r.json.code, 'pc-only', `${method} ${p}`);
  }
  assert.equal(g.store.bench, null);
  assert.equal(g.store.piPairs.length, 0);
  // Writes still need the app header on the PC.
  assert.equal((await req(port, '/api/real-pi', { method: 'PUT', body: g.benchBody(plan.choices, 750) })).status, 403);

  // Bad numbers are refused, and so is a source that isn't manual or telemetry.
  for (const pi of [99, 1000, 'abc', 750.5, null]) assert.equal((await req(port, '/api/real-pi', { method: 'PUT', headers: PC, body: g.benchBody(plan.choices, pi) })).status, 400, String(pi));
  assert.match((await req(port, '/api/real-pi', { method: 'PUT', headers: PC, body: g.benchBody(plan.choices, 758, { cls: 'S2' }) })).json.error, /758 is S1/);
  assert.equal((await req(port, '/api/real-pi', { method: 'PUT', headers: PC, body: g.benchBody(plan.choices, 758, { source: 'guess' }) })).status, 400);
  assert.equal((await req(port, '/api/real-pi', { method: 'PUT', headers: PC, body: { ...g.benchBody(plan.choices, 758), car: 'Not A Car' } })).status, 409);

  // The PC: Garage's prediction comes from the server's own build, not from the page.
  const r = await req(port, '/api/real-pi', { method: 'PUT', headers: PC, body: g.benchBody(plan.choices, 758, { predictedPi: 1 }) });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.bench.pi, 758);
  assert.equal(r.json.bench.cls, 'S1');
  assert.equal(r.json.bench.predictedPi, plan.pi);
  assert.equal(r.json.bench.gap, 758 - plan.pi);
  assert.equal(r.json.bench.source, 'manual');
  assert.equal(r.json.bench.staleAt, null);
  assert.equal(r.json.pair.realPi, 758);
  assert.equal(r.json.pair.draftId, null);
  assert.ok(r.json.pair.parts.length > 0);
  assert.equal(realPiState(g.store.bench, g.car, plan.choices), 'current');
  // The phone sees it.
  assert.equal((await req(port, '/api/real-pi', { headers: PHONE })).json.bench.pi, 758);
  // The pair is on the Parts data page, for anyone.
  const parts = await req(port, '/api/parts', { headers: PHONE });
  assert.equal(parts.status, 200);
  assert.equal(parts.json.piPairs.length, 1);
  assert.equal(parts.json.piPairs[0].car, g.car.car);
  assert.equal(parts.json.piPairs[0].rows[0].predictedPi, plan.pi);
  assert.equal(parts.json.piPairs[0].rows[0].realPi, 758);
});

test('lock-in: a current reading over the target is refused, and the cap check says it is the game\'s number', async (t) => {
  const g = await makeGarage(t);
  const { port, PC, plan, car } = g;
  const over = car.target.pi + 3;
  const set = await req(port, '/api/real-pi', { method: 'PUT', headers: PC, body: g.benchBody(plan.choices, over) });
  const lock = await req(port, '/api/drafts', { method: 'POST', headers: PC, body: { mode: 'free', seed: g.deal.seed, car: car.car, choices: plan.choices, realPiAt: set.json.bench.at } });
  assert.equal(lock.status, 400);
  assert.match(lock.json.error, new RegExp(`the game says ${over}\\. Still 3 PI over the ${car.target.label} target`));
  assert.equal(g.store.drafts.length, 0);
  assert.ok(g.store.bench, 'a refused lock-in keeps the reading');
});

test('lock-in: a current reading inside the window moves onto the draft, which shows the game\'s number', async (t) => {
  const g = await makeGarage(t);
  const { port, PC, PHONE, plan, car } = g;
  const real = car.target.pi - 1;
  const set = await req(port, '/api/real-pi', { method: 'PUT', headers: PC, body: g.benchBody(plan.choices, real) });
  const lock = await req(port, '/api/drafts', { method: 'POST', headers: PC, body: { mode: 'free', seed: g.deal.seed, car: car.car, choices: plan.choices, realPiAt: set.json.bench.at } });
  assert.equal(lock.status, 201, lock.text);
  const d = lock.json.draft;
  assert.equal(d.realPi.pi, real);
  assert.equal(d.realPi.predictedPi, plan.pi);
  assert.equal(d.realPi.draftId, d.id);
  assert.equal(d.build.pi, plan.pi, 'the draft keeps Garage\'s build; the game\'s number sits beside it');
  assert.deepEqual(d.lockInPi, { pi: real, cls: classForPi(real), source: 'game', at: set.json.bench.at }, 'the PI it will be scored with');
  assert.equal(g.store.bench, null, 'the build screen\'s reading moved onto the draft');
  assert.equal(draftWithRealPi(d).build.pi, real);
  // The phone can see it, not change it.
  assert.equal((await req(port, `/api/drafts/${d.id}`, { headers: PHONE })).json.draft.realPi.pi, real);
  assert.equal((await req(port, `/api/drafts/${d.id}/real-pi`, { method: 'PUT', headers: PHONE, body: { pi: real + 1 } })).status, 403);
  // Logging the time: the board placement uses the game's class.
  const res = await req(port, `/api/drafts/${d.id}/result`, { method: 'POST', headers: PC, body: { time: '2:20.000' } });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.draft.result.placement.cls, draftWithRealPi(d).build.piClass);
});

test('lock-in: a stale reading (or one the page didn\'t show as current) is never used', async (t) => {
  const g = await makeGarage(t);
  const { port, PC, plan, car } = g;
  const over = car.target.pi + 3;
  // 1. Marked stale after a change: the lock-in checks Garage's prediction and leaves the reading off.
  let set = await req(port, '/api/real-pi', { method: 'PUT', headers: PC, body: g.benchBody(plan.choices, over) });
  assert.equal((await req(port, '/api/real-pi/stale', { method: 'POST', headers: PC, body: { at: set.json.bench.at } })).json.bench.staleAt !== null, true);
  let lock = await req(port, '/api/drafts', { method: 'POST', headers: PC, body: { mode: 'free', seed: g.deal.seed, car: car.car, choices: plan.choices, realPiAt: set.json.bench.at } });
  assert.equal(lock.status, 201, lock.text);
  assert.equal(lock.json.draft.realPi, undefined);
  assert.ok(g.store.bench, 'a stale reading is left where it was');

  // 2. A reading for a different set of parts: not this build.
  const other = { ...plan.choices, chassis: plan.choices.chassis === 'race' ? 'sport' : 'race' };
  set = await req(port, '/api/real-pi', { method: 'PUT', headers: PC, body: g.benchBody(other, over) });
  assert.equal(set.status, 200);
  assert.equal(realPiState(g.store.bench, car, plan.choices), 'stale');
  lock = await req(port, '/api/drafts', { method: 'POST', headers: PC, body: { mode: 'free', seed: g.deal.seed, car: car.car, choices: plan.choices, realPiAt: set.json.bench.at } });
  assert.equal(lock.status, 201, lock.text);
  assert.equal(lock.json.draft.realPi, undefined);

  // 3. Current, but the page didn't send its time (it showed it as stale): not used either.
  set = await req(port, '/api/real-pi', { method: 'PUT', headers: PC, body: g.benchBody(plan.choices, over) });
  lock = await req(port, '/api/drafts', { method: 'POST', headers: PC, body: { mode: 'free', seed: g.deal.seed, car: car.car, choices: plan.choices } });
  assert.equal(lock.status, 201, lock.text);
  assert.equal(lock.json.draft.realPi, undefined);
  lock = await req(port, '/api/drafts', { method: 'POST', headers: PC, body: { mode: 'free', seed: g.deal.seed, car: car.car, choices: plan.choices, realPiAt: '2026-01-01T00:00:00.000Z' } });
  assert.equal(lock.status, 201, lock.text);
  assert.equal(lock.json.draft.realPi, undefined);
});

test('a draft: set, replace and clear the game\'s PI on the PC; every save is a pair', async (t) => {
  const g = await makeGarage(t);
  const { port, PC, PHONE, plan, car } = g;
  const d = (await req(port, '/api/drafts', { method: 'POST', headers: PC, body: { mode: 'free', seed: g.deal.seed, car: car.car, choices: plan.choices } })).json.draft;
  assert.equal(d.realPi, undefined);
  assert.equal((await req(port, `/api/drafts/${d.id}/real-pi`, { method: 'PUT', headers: PC, body: { pi: 1000 } })).status, 400);
  assert.equal((await req(port, '/api/drafts/nope/real-pi', { method: 'PUT', headers: PC, body: { pi: 750 } })).status, 404);
  assert.equal((await req(port, `/api/drafts/${d.id}/real-pi`, { method: 'DELETE', headers: PC })).status, 404);

  const a = await req(port, `/api/drafts/${d.id}/real-pi`, { method: 'PUT', headers: PC, body: { pi: plan.pi + 2 } });
  assert.equal(a.status, 200, a.text);
  assert.equal(a.json.draft.realPi.pi, plan.pi + 2);
  assert.equal(a.json.draft.realPi.gap, 2);
  assert.equal(a.json.pair.draftId, d.id);
  assert.equal(draftWithRealPi(a.json.draft).realPiState, 'current');
  const b = await req(port, `/api/drafts/${d.id}/real-pi`, { method: 'PUT', headers: PC, body: { pi: plan.pi - 1 } });
  assert.equal(b.json.draft.realPi.pi, plan.pi - 1);
  assert.equal((await req(port, `/api/drafts/${d.id}`, { headers: PHONE })).json.draft.realPi.pi, plan.pi - 1);

  const cleared = await req(port, `/api/drafts/${d.id}/real-pi`, { method: 'DELETE', headers: PC });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.json.draft.realPi, undefined);
  const rows = (await req(port, '/api/parts')).json.piPairs[0].rows;
  assert.equal(rows.length, 2);
  assert.ok(rows.find((r) => r.realPi === plan.pi - 1).cleared, 'the cleared reading is marked');
  assert.equal(rows.find((r) => r.realPi === plan.pi + 2).cleared, undefined);
});

test('telemetry: "use the game\'s PI" is offered only for this car, a matching class and a recent sighting', async (t) => {
  const g = await makeGarage(t);
  const { port, PC, PHONE, plan, car } = g;
  const q = (cls = 'S1', name = car.car) => `/api/real-pi?${new URLSearchParams({ car: name, cls })}`;
  // Nothing seen yet.
  assert.equal((await req(port, q())).json.offer, null);
  // Seen, but the ordinal isn't linked to a car: no offer.
  await g.drive(757, 60_000);
  assert.equal((await req(port, q())).json.offer, null);
  // Linked: offered, to the phone too (it just can't use it).
  await g.capture.recorder.linkOrdinal(4321, car.car);
  const offered = (await req(port, q())).json.offer;
  assert.equal(offered.pi, 757);
  assert.equal(offered.cls, 'S1');
  assert.equal((await req(port, q(), { headers: PHONE })).json.offer.pi, 757);
  assert.equal((await req(port, q('R'))).json.offer, null, 'two classes away');
  assert.equal((await req(port, q('S1', 'Another Car'))).json.offer, null);
  // Never filled in on its own: nothing is saved until the PC asks.
  assert.equal(g.store.bench, null);

  // Using it: the PI must be the one on offer.
  assert.equal((await req(port, '/api/real-pi', { method: 'PUT', headers: PC, body: g.benchBody(plan.choices, 758, { source: 'telemetry' }) })).status, 409);
  assert.equal((await req(port, '/api/real-pi', { method: 'PUT', headers: PHONE, body: g.benchBody(plan.choices, 757, { source: 'telemetry' }) })).status, 403);
  const used = await req(port, '/api/real-pi', { method: 'PUT', headers: PC, body: g.benchBody(plan.choices, 757, { source: 'telemetry' }) });
  assert.equal(used.status, 200, used.text);
  assert.equal(used.json.bench.source, 'telemetry');
  assert.equal(used.json.pair.source, 'telemetry');

  // Ten minutes on, it's no longer offered, and can't be used.
  g.clock.now += TELEMETRY_WINDOW_MS;
  assert.equal((await req(port, q())).json.offer, null);
  const late = await req(port, '/api/real-pi', { method: 'PUT', headers: PC, body: g.benchBody(plan.choices, 757, { source: 'telemetry' }) });
  assert.equal(late.status, 409);
  assert.match(late.json.error, /last 10 minutes/);
  // A fresh drive brings it back.
  await g.drive(757, 0);
  assert.equal((await req(port, q())).json.offer.pi, 757);
});

// ---------- js-spec-idm#94: scored with the lock-in PI; the reading re-checked inside the write ----------

test('a real PI set on a draft after lock-in is shown, but the result is scored and logged to Matsumi with the PI known at lock-in', async (t) => {
  const m = await fakeMatsumi(t);
  const g = await makeGarage(t, { matsumiUrl: m.url });
  const twin = await makeGarage(t, { matsumiUrl: m.url }); // the same draft with no later number, for comparison
  await g.store.updateSettings({ matsumiLogging: true });
  await twin.store.updateSettings({ matsumiLogging: true });
  const { port, PC, plan, car } = g;
  const lockedCls = classForPi(plan.pi);
  const laterPi = plan.pi <= 898 ? plan.pi + 101 : plan.pi - 101;
  assert.notEqual(classForPi(laterPi), lockedCls, 'the later number is another class');

  const lockBody = { mode: 'free', seed: g.deal.seed, car: car.car, choices: plan.choices };
  const d = (await req(port, '/api/drafts', { method: 'POST', headers: PC, body: lockBody })).json.draft;
  assert.deepEqual(d.lockInPi, { pi: plan.pi, cls: lockedCls, source: 'garage', at: null });
  const set = await req(port, `/api/drafts/${d.id}/real-pi`, { method: 'PUT', headers: PC, body: { pi: laterPi } });
  assert.equal(set.status, 200, set.text);
  assert.equal(draftWithRealPi(set.json.draft).build.piClass, classForPi(laterPi), 'shown on the draft');
  assert.deepEqual(set.json.draft.lockInPi, d.lockInPi, 'setting it doesn\'t change the lock-in PI');

  const res = await req(port, `/api/drafts/${d.id}/result`, { method: 'POST', headers: PC, body: { time: '2:20.000' } });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.draft.result.placement.cls, lockedCls, 'the board slot is the lock-in class');
  assert.equal(res.json.draft.realPi.pi, laterPi, 'still shown after the result');

  const td = (await req(twin.port, '/api/drafts', { method: 'POST', headers: twin.PC, body: lockBody })).json.draft;
  const tres = await req(twin.port, `/api/drafts/${td.id}/result`, { method: 'POST', headers: twin.PC, body: { time: '2:20.000' } });
  assert.equal(tres.status, 200, tres.text);
  assert.deepEqual(res.json.draft.result.placement, tres.json.draft.result.placement);
  assert.deepEqual(res.json.draft.result.achievements, tres.json.draft.result.achievements);
  assert.deepEqual(res.json.fresh, tres.json.fresh);

  // Logged to Matsumi: the lock-in PI and class, exactly what the twin sends, not the later number.
  const logged = await req(port, `/api/drafts/${d.id}/matsumi`, { method: 'POST', headers: PC });
  assert.equal(logged.status, 201, logged.text);
  assert.equal(logged.json.sent.pi, plan.pi);
  assert.equal(logged.json.sent.class, lockedCls);
  const tlogged = await req(twin.port, `/api/drafts/${td.id}/matsumi`, { method: 'POST', headers: twin.PC });
  assert.equal(tlogged.status, 201, tlogged.text);
  assert.deepEqual(m.received, [logged.json.sent, tlogged.json.sent]);
  assert.deepEqual(m.received[0], m.received[1]);
  assert.equal((await req(port, `/api/drafts/${d.id}`)).json.draft.realPi.pi, laterPi, 'the later number is still on the draft');

  // Locked in with the game's number, then replaced on the draft by another class: scored with the game's lock-in number.
  const real = car.target.pi - 1;
  const bench = await req(port, '/api/real-pi', { method: 'PUT', headers: PC, body: g.benchBody(plan.choices, real) });
  const d2 = (await req(port, '/api/drafts', { method: 'POST', headers: PC, body: { ...lockBody, realPiAt: bench.json.bench.at } })).json.draft;
  assert.equal(d2.lockInPi.source, 'game');
  const other = classForPi(real) === classForPi(real + 101) ? real - 101 : real + 101;
  assert.equal((await req(port, `/api/drafts/${d2.id}/real-pi`, { method: 'PUT', headers: PC, body: { pi: other } })).status, 200);
  const res2 = await req(port, `/api/drafts/${d2.id}/result`, { method: 'POST', headers: PC, body: { time: '2:20.000' } });
  assert.equal(res2.status, 200, res2.text);
  assert.equal(res2.json.draft.result.placement.cls, classForPi(real));
  const logged2 = await req(port, `/api/drafts/${d2.id}/matsumi`, { method: 'POST', headers: PC });
  assert.equal(logged2.status, 201, logged2.text);
  assert.equal(logged2.json.sent.pi, real);
  assert.equal(logged2.json.sent.class, classForPi(real));
});

test('lock-in: a reading marked stale, cleared or replaced after the check but before the write is never attached', async (t) => {
  const g = await makeGarage(t);
  const { port, PC, plan, car, store } = g;
  const real = car.target.pi - 1;
  const lockBody = { mode: 'free', seed: g.deal.seed, car: car.car, choices: plan.choices };
  // A write that lands between the route's check and its addDraft: queued just before it, so it
  // runs first inside the store's write queue, exactly like a "stale" request arriving meanwhile.
  const addDraft = store.addDraft.bind(store);
  let sneak = null;
  let sneaked = null;
  store.addDraft = (draft, check) => {
    if (sneak) { sneaked = sneak(); sneak = null; }
    return addDraft(draft, check);
  };
  const cases = {
    stale: (at) => store.markBenchStale(at),
    cleared: () => store.clearRealPi(),
    replaced: () => store.setRealPi({ record: { ...store.bench, pi: real - 1, gap: real - 1 - plan.pi, pairId: 'a-newer-reading' } }),
  };
  for (const [name, write] of Object.entries(cases)) {
    const set = await req(port, '/api/real-pi', { method: 'PUT', headers: PC, body: g.benchBody(plan.choices, real) });
    assert.equal(set.status, 200, set.text);
    assert.equal(realPiState(store.bench, car, plan.choices), 'current', name);
    sneak = () => write(set.json.bench.at);
    const lock = await req(port, '/api/drafts', { method: 'POST', headers: PC, body: { ...lockBody, realPiAt: set.json.bench.at } });
    await sneaked;
    assert.equal(lock.status, 409, `${name}: ${lock.text}`);
    assert.match(lock.json.error, /changed while it was being locked in/, name);
    assert.equal(store.drafts.length, 0, `${name}: nothing saved`);
    if (name === 'stale') assert.ok(store.bench.staleAt, 'the stale mark stuck, on the build screen');
  }
  // The newer reading is still on the build screen: nothing was moved off it.
  assert.equal(store.bench.pairId, 'a-newer-reading');

  // With nothing landing in between, the same lock-in goes through and takes the reading along.
  const set = await req(port, '/api/real-pi', { method: 'PUT', headers: PC, body: g.benchBody(plan.choices, real) });
  const lock = await req(port, '/api/drafts', { method: 'POST', headers: PC, body: { ...lockBody, realPiAt: set.json.bench.at } });
  assert.equal(lock.status, 201, lock.text);
  assert.equal(lock.json.draft.realPi.pi, real);
  assert.equal(lock.json.draft.realPi.pairId, set.json.bench.pairId);
  assert.equal(lock.json.draft.realPi.staleAt, null);
  assert.equal(store.bench, null);
});

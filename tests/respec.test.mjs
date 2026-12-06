// Re-spec: real builds from the board, new class targets, delta pricing and the anchored prediction.
import './fixtures/no-real-apps.mjs'; // never a real app or the internet
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { boardCars } from '../lib/cars.mjs';
import { classForPi, bandFor } from '../lib/classes.mjs';
import { createRng, dailySeed } from '../lib/rng.mjs';
import {
  respecSheet, respecTargets, pickTarget, dealRespec, computeBuild, checkChoice, resolveOptions, cheapestBuild, cheapestInWindow,
  labourFor, partCost, lockProblem, limitsFor, startChoices, respecBrief, RESPEC_DOWN, RESPEC_UP, RESPEC_BUDGET, LABOUR_MIN, HAND_MIN, HAND_MAX,
} from '../lib/garage.mjs';
import { fitModel, predictRespec, predict, respecBand, curveSlope, smoothCurveAt, bandAt, adjustmentChanges, adjustments, RESPEC_NOISE_S, RESPEC_FLOOR_S } from '../lib/model.mjs';
import { earnedAchievements, scoreRun, ACHIEVEMENTS, shareCard, OVERKILL_PI } from '../lib/achievements.mjs';
import { matsumiRunFor } from '../lib/matsumi.mjs';

const RUNS = JSON.parse(fs.readFileSync(new URL('./fixtures/runs.json', import.meta.url), 'utf8'));
const CARS = boardCars(RUNS);
const MODEL = fitModel(RUNS);
const SHEETS = CARS.map(respecSheet);
const byName = (name) => SHEETS.find((c) => c.car === name);

// ---------- the build as it stands ----------

test('a re-spec starts from the real build: its board PI, class and time, exactly', () => {
  for (const [i, car] of SHEETS.entries()) {
    const now = computeBuild(car, car.fitted);
    assert.equal(now.pi, CARS[i].best.pi, car.car);
    assert.equal(car.currentPi, CARS[i].best.pi);
    assert.equal(car.currentClass, CARS[i].best.class);
    assert.equal(car.realMs, CARS[i].best.timeMs);
    assert.equal(now.credits, 0, 'nothing to pay for what is already fitted');
    assert.deepEqual(now.parts, []);
    assert.ok(car.basePi >= 100, `${car.car} stock-equivalent ${car.basePi}`);
    assert.ok(car.basePi < car.currentPi, 'the parts add PI');
    assert.deepEqual(startChoices(car), { ...car.fitted });
  }
  // Same car, same assumed parts, every time.
  assert.deepEqual(CARS.map(respecSheet), SHEETS);
  // Most board builds read as JS Spec, like the real board.
  assert.ok(SHEETS.filter((c) => computeBuild(c, c.fitted).js).length >= SHEETS.length * 0.7);
});

test('the status label comes through; notes never do', () => {
  const [sheet] = boardCars([{ car: 'Test GT', pi: 850, class: 'S2', timeMs: 140_000, status: 'JS  Insanity', notes: 'secret setup notes' }]);
  assert.equal(sheet.best.status, 'JS Insanity');
  const card = respecSheet(sheet);
  assert.equal(card.status, 'JS Insanity');
  assert.doesNotMatch(JSON.stringify(card), /secret/);
});

// ---------- targets ----------

test('targets: always a different class, never X, within a plausible PI range, and reachable', () => {
  let downs = 0;
  let ups = 0;
  for (const car of SHEETS) {
    const all = respecTargets(car);
    assert.ok(all.length, `${car.car} has a target`);
    for (const t of all) {
      assert.notEqual(t.cls, car.currentClass, `${car.car}: ${t.label}`);
      assert.notEqual(t.cls, 'X');
      assert.equal(classForPi(t.pi), t.cls, 'the cap is inside its class');
      assert.equal(t.min, bandFor(t.cls).min);
      if (t.dir === 'down') {
        downs++;
        assert.ok(car.currentPi - t.pi >= RESPEC_DOWN.min && car.currentPi - t.pi <= RESPEC_DOWN.max, `${car.car} ${car.currentPi} → ${t.label}`);
      } else {
        ups++;
        assert.ok(t.pi - car.currentPi >= RESPEC_UP.min && t.pi - car.currentPi <= RESPEC_UP.max, `${car.car} ${car.currentPi} → ${t.label}`);
        assert.ok(t.pi - t.min >= 10, 'room to land in the window');
      }
      assert.ok(Number.isFinite(cheapestInWindow(car, t.min, t.pi)));
    }
  }
  assert.ok(downs > 0 && ups > 0);
});

test('the dealt target comes with a budget that can afford it, but not lavishly', () => {
  const rng = createRng(77);
  for (const car of SHEETS) {
    const { target, budget, cheapest } = pickTarget(car, rng);
    const plan = cheapestBuild(car, target.min, target.pi);
    assert.equal(plan.credits, cheapest);
    assert.ok(budget >= cheapest + 2500 || budget === 60_000, `${car.car} ${budget} vs ${cheapest}`);
    assert.ok(budget <= Math.max(3000, Math.ceil(cheapest * 1.9 / 500) * 500, Math.ceil((cheapest + 2500) / 500) * 500));
    const b = computeBuild(car, plan.choices, { budget, capPi: target.pi, floorPi: target.min });
    assert.ok(b.ok, `${car.car}: cheapest plan fits`);
    assert.equal(lockProblem(b, target), '');
  }
});

test('every target can be afforded: a low-D build pushed up to C never gets a target dearer than the biggest budget', () => {
  // The fixture board has nothing under 376 PI. Lower down, adding 100+ PI can cost 80,000 CR,
  // more than the 60,000 CR a re-spec budget is capped at.
  let ups = 0;
  for (let pi = 280; pi <= 335; pi += 1) {
    for (const name of ['Test RWD', '2015 Audi RS6']) {
      const car = respecSheet(boardCars([{ car: name, pi, timeMs: 150_000 }])[0]);
      for (const t of respecTargets(car)) {
        if (t.dir === 'up') ups++;
        assert.ok(cheapestInWindow(car, t.min, t.pi) <= RESPEC_BUDGET.max, `${name} ${pi} → ${t.label}`);
      }
      const pick = pickTarget(car, createRng(pi));
      if (pick) assert.ok(pick.budget >= pick.cheapest && pick.budget <= RESPEC_BUDGET.max, `${name} ${pi}: ${pick.budget} for ${pick.cheapest}`);
    }
  }
  assert.ok(ups > 0, 'low-D builds still get up targets');
});

test('re-spec deals: 3-5 real builds, each with its own target and budget, both directions seen', () => {
  const dirs = new Set();
  const keys = new Set(CARS.map((c) => c.key));
  for (let seed = 0; seed < 150; seed++) {
    const d = dealRespec(CARS, seed);
    assert.equal(d.game, 'respec');
    assert.ok(d.hand.length >= HAND_MIN && d.hand.length <= HAND_MAX);
    assert.equal(new Set(d.hand.map((c) => c.key)).size, d.hand.length);
    for (const c of d.hand) {
      assert.ok(keys.has(c.key));
      assert.notEqual(c.target.cls, c.currentClass);
      dirs.add(c.target.dir);
      assert.ok(c.budget >= 3000 && c.budget % 500 === 0);
      assert.equal(c.brief, respecBrief(c));
      assert.deepEqual(limitsFor(d, c), { budget: c.budget, capPi: c.target.pi, floorPi: c.target.min });
    }
  }
  assert.deepEqual([...dirs].sort(), ['down', 'up']);
  assert.throws(() => dealRespec(CARS.slice(0, 2), 1), /at least 3 builds/);
});

test('briefs read like the brief', () => {
  const car = { ...byName('BMW M4 CS'), target: { dir: 'down', cls: 'A', pi: 700, label: 'A 700' } };
  assert.equal(respecBrief(car), 'Take your S2 876 BMW M4 CS down to A 700');
  const up = { ...byName('2017 Alfa Romeo Giulia Quadrifoglio'), target: { dir: 'up', cls: 'R', pi: 930, label: 'R 930' } };
  assert.equal(respecBrief(up), 'Push the 2017 Alfa Romeo Giulia Quadrifoglio (S2 822) up to R 930');
});

test('daily re-spec is the same deal on the same day, different on other days, whatever the board order', () => {
  const day = (date, cars = CARS) => dealRespec(cars, dailySeed(date), { mode: 'daily', date });
  assert.deepEqual(day('2026-11-28'), day('2026-11-28'));
  assert.deepEqual(day('2026-11-28', boardCars({ runs: RUNS.runs.slice().reverse() })), day('2026-11-28'));
  const week = ['2026-11-22', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28'].map((d) => JSON.stringify(day(d).hand.map((c) => [c.key, c.target.label])));
  assert.ok(new Set(week).size >= 6);
});

// ---------- delta maths ----------

const M4 = byName('BMW M4 CS');
const fitOf = (car, cat) => resolveOptions(car).find((c) => c.id === cat).options.find((o) => o.id === car.fitted[cat]);
const optOf = (car, cat, id) => resolveOptions(car).find((c) => c.id === cat).options.find((o) => o.id === id);

test('stripping a part saves its PI and costs labour (a quarter of the dearer part, min 500), never a refund', () => {
  assert.equal(labourFor(0, 0), LABOUR_MIN);
  assert.equal(labourFor(15_000, 0), 3750);
  assert.equal(labourFor(2500, 6000), 1500);
  assert.equal(labourFor(3000, 0), 750);
  const car = M4;
  const engine = fitOf(car, 'engine');
  assert.ok(engine.id !== 'stock', 'the M4 build has engine work');
  const b = computeBuild(car, { ...car.fitted, engine: 'stock' });
  assert.equal(b.pi, car.currentPi - engine.pi);
  assert.equal(b.piChange, -engine.pi);
  assert.equal(b.credits, labourFor(engine.credits, 0));
  assert.ok(b.credits > 0, 'stripping is never free');
  assert.deepEqual(b.parts.map((p) => [p.category, p.action, p.pi, p.from]), [['engine', 'strip', -engine.pi, engine.label]]);
  assert.ok(b.hp < computeBuild(car, car.fitted).hp, 'less power');
});

test('adding a part costs its full price and adds exactly its PI difference; strips and adds sum', () => {
  const car = byName('2017 Alfa Romeo Giulia Quadrifoglio');
  const cats = resolveOptions(car);
  // Find a category with something better than what's fitted.
  const cat = cats.find((c) => c.options.some((o) => o.pi > fitOf(car, c.id).pi && o.credits > 0));
  const fit = fitOf(car, cat.id);
  const up = cat.options.filter((o) => o.pi > fit.pi).sort((a, b) => b.pi - a.pi)[0];
  const add = computeBuild(car, { ...car.fitted, [cat.id]: up.id });
  assert.equal(add.pi, car.currentPi + up.pi - fit.pi);
  assert.equal(add.credits, up.credits);
  assert.equal(add.parts[0].action, 'add');
  assert.deepEqual(partCost(fit, fit), { credits: 0, action: null });
  // Strip one category and add in another: costs and PI add up.
  const other = cats.find((c) => c.id !== cat.id && fitOf(car, c.id).pi > 0);
  const both = computeBuild(car, { ...car.fitted, [cat.id]: up.id, [other.id]: 'stock' });
  assert.equal(both.credits, up.credits + labourFor(fitOf(car, other.id).credits, 0));
  assert.equal(both.pi, car.currentPi + (up.pi - fit.pi) - fitOf(car, other.id).pi);
  // Changing your mind back costs nothing.
  assert.equal(computeBuild(car, car.fitted).credits, 0);
});

test('while over a down target you may strip but not add; once under, the cap holds as usual', () => {
  const car = M4;
  const limits = { budget: 50_000, capPi: 700, floorPi: 601 };
  const cats = resolveOptions(car);
  const addable = cats.find((c) => c.options.some((o) => o.pi > fitOf(car, c.id).pi));
  const upId = addable.options.find((o) => o.pi > fitOf(car, addable.id).pi).id;
  const refused = checkChoice(car, car.fitted, addable.id, upId, limits);
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /adds PI while you're still \d+ over the 700 target/);
  assert.ok(checkChoice(car, car.fitted, 'engine', 'stock', limits).ok, 'stripping is allowed while over');
  const tooPoor = checkChoice(car, car.fitted, 'engine', 'stock', { ...limits, budget: 100 });
  assert.equal(tooPoor.limit, 'budget');
  // lock-in reasons
  const over = computeBuild(car, car.fitted, limits);
  assert.match(lockProblem(over, { label: 'A 700', cls: 'A' }), /Still \d+ PI over the A 700 target/);
  const deep = computeBuild(car, Object.fromEntries(Object.keys(car.fitted).map((k) => [k, 'stock'])), { budget: 99_999, capPi: 760, floorPi: 701 });
  if (deep.pi < 701) assert.match(lockProblem(deep, { label: 'S1 760', cls: 'S1' }), /PI short of S1 \(needs 701\+\)/);
});

// ---------- the anchored prediction ----------

test('no change predicts your real time exactly', () => {
  for (const car of SHEETS.slice(0, 30)) {
    const now = computeBuild(car, car.fitted);
    const p = predictRespec(MODEL, now, now, car.realMs);
    assert.equal(p.ms, car.realMs, car.car);
    assert.equal(p.piChange, 0);
    assert.deepEqual(p.adjustments, []);
  }
});

test('the anchored time moves monotonically with the PI change: more PI is never slower', () => {
  for (const car of SHEETS) {
    const now = computeBuild(car, car.fitted);
    let prev = Infinity;
    for (let d = -130; d <= 120; d += 2) {
      const p1 = Math.min(999, Math.max(100, now.pi + d));
      const p = predictRespec(MODEL, { ...now, pi: p1 }, now, car.realMs);
      assert.ok(p.baseMs <= prev, `${car.car}: ${p1} gives ${p.baseMs} after ${prev}`);
      if (d < 0) assert.ok(p.baseMs >= car.realMs, 'down is slower than the real run');
      if (d > 0 && p1 > now.pi) assert.ok(p.baseMs <= car.realMs, 'up is faster');
      prev = p.baseMs;
    }
  }
  // The slope is the (smoothed) curve's own: negative wherever the curve falls.
  for (const [a, b] of [[840, 845], [700, 800], [876, 876], [900, 760]]) assert.ok(curveSlope(MODEL.knots, a, b) < 0, `${a}-${b}`);
  assert.ok(Math.abs(curveSlope(MODEL.knots, 820, 860) - (smoothCurveAt(MODEL.knots, 860) - smoothCurveAt(MODEL.knots, 820)) / 40) < 1e-12);
});

test('odd boards: a typo\'d time never becomes a real time, and a steep curve can\'t predict zero or less', () => {
  // A 5-second or a 27-hour run is not a real time: it isn't dealt as a build.
  const typos = boardCars([...RUNS.runs, { car: 'Typo GT', pi: 820, timeMs: 5000 }, { car: 'Slow Typo', pi: 700, timeMs: 99_000_000 }, { car: 'Typo GT', pi: 820, timeMs: '131000' }]);
  assert.equal(typos.length, CARS.length + 1);
  assert.equal(typos.find((c) => c.car === 'Typo GT').best.timeMs, 131_000, 'its valid run, as a number');
  assert.ok(!typos.some((c) => c.car === 'Slow Typo'));
  // A small board with a steep curve and one very fast car: real time minus the curve's drop
  // would go below zero. The prediction stays positive, never under half the real time, and
  // more PI is still never slower.
  const steep = [
    { car: 'A', pi: 500, timeMs: 600_000 }, { car: 'B', pi: 600, timeMs: 400_000 }, { car: 'C', pi: 700, timeMs: 200_000 },
    { car: 'D', pi: 800, timeMs: 60_000 }, { car: 'E', pi: 900, timeMs: 40_000 }, { car: 'F', pi: 640, timeMs: 45_000 },
  ];
  const model = fitModel(steep);
  const fast = respecSheet(boardCars(steep).find((c) => c.car === 'F'));
  const now = computeBuild(fast, fast.fitted);
  let prev = Infinity;
  for (let d = -130; d <= 120; d += 5) {
    const p = predictRespec(model, { ...now, pi: now.pi + d }, now, fast.realMs);
    assert.ok(Number.isFinite(p.ms) && Number.isFinite(p.bandMs));
    assert.ok(p.baseMs >= fast.realMs / 2 - 1, `+${d} PI: ${p.baseMs}`);
    assert.ok(p.baseMs <= prev, 'more PI is never slower');
    prev = p.baseMs;
  }
  // On the real board the floor never bites (the biggest drop is far less than half).
  for (const car of SHEETS) {
    const cur = computeBuild(car, car.fitted);
    const p = predictRespec(MODEL, { ...cur, pi: Math.min(999, cur.pi + 120) }, cur, car.realMs);
    assert.ok(Math.abs(p.curveMs - p.slope * p.piChange * 1000) <= 10, car.car);
  }
});

test('the M4 example: real 2:09.175 at S2 876, down to S1 800, predicts slower with its working shown', () => {
  const car = M4;
  // (A 700 would be 176 PI off: more than its assumed parts can strip, and past the 130-PI limit.)
  assert.equal(cheapestBuild(car, 601, 700), null);
  const target = { dir: 'down', cls: 'S1', pi: 800, min: 701, label: 'S1 800' };
  const plan = cheapestBuild(car, target.min, target.pi);
  assert.ok(plan, 'reachable');
  const now = computeBuild(car, car.fitted);
  const b = computeBuild(car, plan.choices, { budget: 99_999, capPi: 800, floorPi: 701 });
  const p = predictRespec(MODEL, b, now, car.realMs);
  assert.equal(p.realMs, 129_175);
  assert.equal(p.fromPi, 876);
  assert.ok(p.ms > 129_175 + 3_000, `${p.ms}`);
  assert.ok(Math.abs(p.curveMs - p.slope * (b.pi - 876) * 1000) <= 10, 'slope × PI change (slope is rounded to 4 places)');
  assert.ok(Math.abs(p.ms - (129.175 + p.curveMs / 1000) * (1 + p.adjPct / 100) * 1000) <= 2);
});

test('band: tighter than From stock, floored, grows with the size of the change, reaches the curve band for big changes', () => {
  // Pure band logic at a fixed new PI.
  const p1 = 840;
  const curve = bandAt(MODEL, p1);
  assert.equal(respecBand(MODEL, p1, p1), Math.min(curve, Math.max(RESPEC_FLOOR_S, RESPEC_NOISE_S)));
  let prev = 0;
  for (let dp = 0; dp <= 300; dp += 5) {
    const b = respecBand(MODEL, p1 - dp, p1);
    assert.ok(b >= prev - 1e-12 && b <= curve + 1e-12, `dp ${dp}: ${b}`);
    prev = b;
  }
  assert.equal(respecBand(MODEL, p1 - 300, p1), curve, 'a huge change is as uncertain as a fresh car');
  assert.ok(respecBand(MODEL, p1 - 20, p1) < curve / 2, 'a small change is much tighter');

  // Real builds from deals: never wider than the From-stock band for the same build.
  const rng = createRng(5);
  for (let seed = 0; seed < 60; seed++) {
    for (const car of dealRespec(CARS, seed).hand) {
      const cats = resolveOptions(car);
      const ch = Object.fromEntries(cats.map((c) => [c.id, rng.pick(c.options).id]));
      for (const choices of [ch, cheapestBuild(car, car.target.min, car.target.pi).choices]) {
        const b = computeBuild(car, choices);
        const p = predictRespec(MODEL, b, computeBuild(car, car.fitted), car.realMs);
        assert.ok(p.bandMs <= predict(MODEL, b).bandMs, `${car.car}`);
        assert.equal(p.stockBandMs, predict(MODEL, b).bandMs);
        assert.ok(p.bandMs >= RESPEC_FLOOR_S * 1000 - 1);
        assert.equal(p.loMs, p.ms - p.bandMs);
      }
    }
  }
});

test('adjustments count only what changed', () => {
  const was = [{ id: 'compound', label: 'Slick tyres', pct: -0.5, why: 'w' }, { id: 'js', label: 'JS Spec driver factor', pct: -0.4, why: 'j' }];
  const now = [{ id: 'compound', label: 'Semi-slick tyres', pct: 0, why: 'w' }, { id: 'aero', label: 'No aero', pct: 0.5, why: 'a' }];
  const diff = adjustmentChanges(was, now.filter((a) => a.pct));
  assert.deepEqual(diff.map((a) => [a.id, a.pct]).sort(), [['aero', 0.5], ['compound', 0.5], ['js', 0.4]]);
  assert.match(diff.find((a) => a.id === 'js').label, /^No longer: JS Spec/);
  const car = M4;
  const now2 = computeBuild(car, car.fitted);
  assert.deepEqual(adjustmentChanges(adjustments(now2), adjustments(now2)), []);
});

test('the honest backtest on the board\'s repeat cars is reported', () => {
  const m = MODEL.metrics;
  assert.equal(m.anchorPairs, 24);
  assert.ok(m.anchorMae > 0 && m.anchorCurveMae > 0);
});

// ---------- trophies, share card, Matsumi ----------

const rsDraft = (dir, over = {}) => ({
  id: 'r1',
  mode: 'free',
  game: 'respec',
  date: '2026-11-28',
  budget: 10_000,
  car: { car: 'BMW M4 CS', year: 2022, currentPi: 876, currentClass: 'S2', realMs: 129_175, target: dir === 'down' ? { dir, cls: 'A', pi: 700, min: 601, label: 'A 700' } : { dir, cls: 'R', pi: 980, min: 901, label: 'R 980' } },
  build: { credits: 5000, pi: dir === 'down' ? 690 : 960, capPi: dir === 'down' ? 700 : 980, js: false, rotation: 2, piClass: dir === 'down' ? 'A' : 'R', drivetrain: 'RWD', piChange: dir === 'down' ? -186 : 84, ...over.build },
  prediction: { ms: 140_000, bandMs: 1_500, anchored: true, realMs: 129_175 },
  placement: { overall: 60, classPos: 10, cls: 'A' },
});
const earn = (d, realMs) => earnedAchievements({ draft: d, score: scoreRun({ predictedMs: d.prediction.ms, bandMs: d.prediction.bandMs, realMs }), realMs, priorResults: 3 });

test('Detuned and still dangerous: a re-spec down that beats its prediction', () => {
  assert.ok(earn(rsDraft('down'), 139_000).includes('detuned'));
  assert.ok(!earn(rsDraft('down'), 141_000).includes('detuned'), 'must beat it');
  assert.ok(!earn(rsDraft('up'), 139_000).includes('detuned'), 'must be a downgrade');
  assert.ok(!earn({ ...rsDraft('down'), game: 'stock' }, 139_000).includes('detuned'), 're-spec only');
});

test('Overkill: a re-spec up of 75+ PI; Surgeon: exactly on the target PI and in the band', () => {
  assert.equal(OVERKILL_PI, 75);
  assert.ok(earn(rsDraft('up'), 150_000).includes('overkill'));
  assert.ok(!earn(rsDraft('up', { build: { piChange: 74 } }), 150_000).includes('overkill'));
  assert.ok(earn(rsDraft('down', { build: { pi: 700 } }), 140_500).includes('surgeon'));
  assert.ok(!earn(rsDraft('down', { build: { pi: 699 } }), 140_500).includes('surgeon'));
  assert.ok(!earn(rsDraft('down', { build: { pi: 700 } }), 145_000).includes('surgeon'), 'out of the band');
  for (const id of ['detuned', 'overkill', 'surgeon']) assert.ok(ACHIEVEMENTS.some((a) => a.id === id && a.title && a.how));
  assert.equal(ACHIEVEMENTS.find((a) => a.id === 'detuned').title, 'Detuned and still dangerous');
});

test('share card and Matsumi notes say it was a re-spec, with the real starting point', () => {
  const d = rsDraft('down');
  const text = shareCard(d);
  assert.match(text, /Re-spec/);
  assert.match(text, /S2 876 → A 690/);
  assert.match(text, /real 2:09\.175 at 876/);
  assert.ok(text.split('\n').length <= 7);
  const body = matsumiRunFor({ ...d, build: { ...d.build, parts: [] }, result: { realMs: 139_000, date: '2026-11-28' } });
  assert.match(body.status, /^JS Garage draft \/ re-spec/);
  assert.match(body.notes, /re-spec of the S2 876 build \(2:09\.175\)/);
});

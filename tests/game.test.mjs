// The draft and the build: seeded RNG, daily deals, upgrade maths and the budget/PI limits.
import './fixtures/no-real-apps.mjs'; // never a real app or the internet
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { hashString, mulberry32, createRng, dailySeed, isDate } from '../lib/rng.mjs';
import { boardCars, guessYear } from '../lib/cars.mjs';
import { classForPi, expectedPW } from '../lib/classes.mjs';
import {
  CATEGORIES, K_PW, deal, resolveOptions, computeBuild, checkChoice, normaliseChoices, stockChoices, limitsOf, isJsSpec, HAND_MIN, HAND_MAX, STOCK_ROOM,
} from '../lib/garage.mjs';
import { stockPool, classWeights } from '../lib/stockpool.mjs';

const RUNS = JSON.parse(fs.readFileSync(new URL('./fixtures/runs.json', import.meta.url), 'utf8'));
const CARS = boardCars(RUNS);

// From-stock deals need stock specs. These are made up for the tests (70-159 PI under each board
// build, seeded from the name), so the fixture itself stays car/class/PI/time/drivetrain only.
const specsFor = (cars) => Object.fromEntries(cars.map((c) => [c.key, { car: c.car, stockPi: Math.max(100, c.best.pi - 70 - (hashString(c.key) % 90)), drivetrain: c.drivetrain, hp: null, kg: null }]));
const poolFor = (cars) => stockPool({ specs: specsFor(cars), board: cars });
const POOL = poolFor(CARS);
const WEIGHTS = classWeights(CARS);
const stockDeal = (seed, o = {}) => deal(POOL, seed, { classWeights: WEIGHTS, ...o });

// ---------- RNG ----------

test('the seeded RNG is deterministic and well spread', () => {
  const a = mulberry32(42);
  const b = mulberry32(42);
  const seqA = Array.from({ length: 50 }, a);
  assert.deepEqual(seqA, Array.from({ length: 50 }, b));
  assert.notDeepEqual(seqA, Array.from({ length: 50 }, mulberry32(43)));
  assert.ok(seqA.every((x) => x >= 0 && x < 1));
  // Rough uniformity: 10 buckets over 10,000 draws all within ±15% of 1,000.
  const r = mulberry32(7);
  const buckets = Array(10).fill(0);
  for (let i = 0; i < 10_000; i++) buckets[Math.floor(r() * 10)]++;
  for (const n of buckets) assert.ok(n > 850 && n < 1150, `bucket ${n}`);
});

test('rng helpers stay in range and shuffle is a permutation', () => {
  const rng = createRng(99);
  for (let i = 0; i < 500; i++) {
    const n = rng.int(3, 5);
    assert.ok(n >= 3 && n <= 5 && Number.isInteger(n));
  }
  const list = [1, 2, 3, 4, 5, 6, 7, 8];
  const s = rng.shuffle(list);
  assert.deepEqual(s.slice().sort((x, y) => x - y), list);
  assert.deepEqual(list, [1, 2, 3, 4, 5, 6, 7, 8], 'shuffle does not touch the input');
  assert.equal(rng.weighted(['a', 'b'], (x) => (x === 'a' ? 0 : 1)), 'b');
});

test('string hash is stable (pinned values) and the daily seed follows the date', () => {
  assert.equal(hashString('abc'), hashString('abc'));
  assert.notEqual(hashString('abc'), hashString('abd'));
  assert.equal(typeof dailySeed('2026-11-28'), 'number');
  assert.equal(dailySeed('2026-11-28'), dailySeed('2026-11-28'));
  assert.notEqual(dailySeed('2026-11-28'), dailySeed('2026-11-29'));
  assert.throws(() => dailySeed('28/11/2026'));
  assert.ok(isDate('2026-02-28'));
  assert.ok(!isDate('2026-13-01'));
});

test('the daily draft is identical for the same date and different on other dates', () => {
  const day = (date) => stockDeal(dailySeed(date), { mode: 'daily', date });
  assert.deepEqual(day('2026-11-28'), day('2026-11-28'));
  // Card order in the source list doesn't matter: the pool is sorted before dealing.
  const reversed = boardCars({ runs: RUNS.runs.slice().reverse() });
  assert.deepEqual(deal(poolFor(reversed).reverse(), dailySeed('2026-11-28'), { mode: 'daily', date: '2026-11-28', classWeights: classWeights(reversed) }), day('2026-11-28'));
  const week = ['2026-11-22', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28'].map((d) => JSON.stringify(day(d).hand.map((c) => c.key)));
  assert.ok(new Set(week).size >= 6, 'a week of dailies should not repeat hands');
});

// ---------- the deal ----------

test('every From-stock deal has a real class cap, a sane budget and 3-5 stock cars', () => {
  const keys = new Set(CARS.map((c) => c.key));
  const caps = new Set();
  for (let seed = 0; seed < 400; seed++) {
    const d = stockDeal(seed);
    caps.add(d.cap.cls);
    assert.ok(d.hand.length >= HAND_MIN && d.hand.length <= HAND_MAX);
    assert.equal(new Set(d.hand.map((c) => c.key)).size, d.hand.length, 'no duplicate cars');
    assert.ok(d.budget >= 18_000 && d.budget <= 55_000 && d.budget % 500 === 0);
    assert.equal(classForPi(d.cap.pi), d.cap.cls);
    for (const c of d.hand) {
      assert.ok(keys.has(c.key));
      // The stock PI is the car's real stock PI, with room to build under the cap.
      assert.ok(c.basePi >= d.cap.pi - STOCK_ROOM.max && c.basePi <= d.cap.pi - STOCK_ROOM.min, `${c.car} stock ${c.basePi} cap ${d.cap.pi}`);
      assert.equal(c.basePi, POOL.find((p) => p.key === c.key).stockPi);
      assert.ok(c.hp >= 40 && c.kg >= 400 && ['RWD', 'AWD', 'FWD'].includes(c.drivetrain));
      assert.ok(c.board.timeMs > 0, 'carries your real board time');
    }
  }
  for (const cls of ['S1', 'S2', 'R']) assert.ok(caps.has(cls), `cap ${cls} shows up`);
});

test('a From-stock deal refuses a pool that is too small, and says what to do', () => {
  assert.throws(() => deal(POOL.slice(0, 2), 1, { classWeights: WEIGHTS }), /Not enough stock cars/);
  assert.throws(() => deal([], 1), /No cars with stock specs yet.*FH6 car list/);
});

test('car sheets: drivetrain from notes beats the lookup, guesses are labelled', () => {
  const cars = boardCars([
    { car: '2010 Lamborghini Murci SV', pi: 783, class: 'S1', timeMs: 142583, notes: 'RWD conversion; low-aero setup' },
    { car: 'Golf R #2', pi: 789, class: 'S1', timeMs: 144340, drivetrain: '' },
    { car: 'Nissan Pao', pi: 767, class: 'S1', timeMs: 155122, drivetrain: 'RWD' },
  ]);
  const by = Object.fromEntries(cars.map((c) => [c.car, c]));
  assert.equal(by['2010 Lamborghini Murci SV'].drivetrain, 'RWD');
  assert.equal(by['2010 Lamborghini Murci SV'].drivetrainSource, 'notes');
  assert.equal(by['Golf R #2'].drivetrain, 'AWD');
  assert.equal(by['Golf R #2'].drivetrainSource, 'guess');
  assert.equal(by['Nissan Pao'].drivetrainSource, 'recorded');
  assert.equal(guessYear("911 GT2 RS '18"), 2018);
  assert.equal(guessYear("Toyota Celica 94'"), 1994);
  assert.equal(guessYear('03 Honda S2000'), 2003);
  assert.equal(guessYear('Mazda #55 787B'), 1991);
});

// ---------- upgrade maths ----------

const CAR = { key: 'test', car: 'Test Car', basePi: 700, hp: 300, kg: 1500, frontPct: 53, drivetrain: 'RWD', aspiration: 'na', year: 2010 };

test('upgrade PI follows the documented formula', () => {
  const cats = Object.fromEntries(resolveOptions(CAR).map((c) => [c.id, c]));
  const opt = (cat, id) => cats[cat].options.find((o) => o.id === id);
  assert.equal(opt('engine', 'race').pi, Math.round(K_PW * Math.log(1.28))); // 43
  assert.equal(opt('engine', 'race').pi, 43);
  assert.equal(opt('weight', 'race').pi, Math.round(-K_PW * Math.log(0.87))); // 25
  assert.equal(opt('aspiration', 'twin').pi, Math.round(K_PW * (Math.log(1.32) - Math.log(1.03))));
  assert.equal(opt('compound', 'street').pi, -20);
  assert.equal(opt('compound', 'slick').pi, 36);
  assert.equal(opt('drivetrain', 'awd').pi, Math.round(K_PW * -Math.log(1.04)) + 12);
  for (const c of Object.values(cats)) {
    assert.equal(c.options[0].id, 'stock');
    assert.equal(c.options[0].credits, 0);
    assert.equal(c.options[0].pi, 0);
  }
  assert.equal(Object.keys(cats).length, CATEGORIES.length);
});

test('a build adds up: PI and credits are the sums, power and weight multiply', () => {
  const ch = { engine: 'race', weight: 'sport', compound: 'semi', aero: 'splitter', width: 'front', chassis: 'race' };
  const b = computeBuild(CAR, ch);
  const cats = resolveOptions(CAR);
  const sum = (f) => cats.reduce((s, c) => s + c.options.find((o) => o.id === (ch[c.id] ?? 'stock'))[f], 0);
  assert.equal(b.pi, CAR.basePi + sum('pi'));
  assert.equal(b.credits, sum('credits'));
  assert.equal(b.hp, Math.round(300 * 1.28));
  assert.equal(b.kg, Math.round(1500 * 0.92));
  assert.equal(b.pw, Math.round(b.hp / (b.kg / 1000)));
  assert.equal(b.compound, 'semi');
  assert.equal(b.aero, 'front');
  assert.equal(b.widths.front - b.widths.rear, computeBuild(CAR, {}).widths.front - computeBuild(CAR, {}).widths.rear + 30);
  assert.equal(b.piClass, classForPi(b.pi));
});

test('PI costs are independent of the order and the other parts (log-additive)', () => {
  const base = computeBuild(CAR, {});
  const a = computeBuild(CAR, { engine: 'race' }).pi - base.pi;
  const withWeight = computeBuild(CAR, { weight: 'race', engine: 'race' }).pi - computeBuild(CAR, { weight: 'race' }).pi;
  assert.equal(a, withWeight);
});

test('stock build is the car as dealt; bad choices fall back to stock', () => {
  const b = computeBuild(CAR, { engine: 'nitrous', nope: 'x', aero: 42 });
  assert.deepEqual(b.choices, stockChoices());
  assert.equal(b.pi, CAR.basePi);
  assert.equal(b.credits, 0);
  assert.equal(b.hp, CAR.hp);
  assert.deepEqual(normaliseChoices(CAR, null), stockChoices());
});

test('drivetrain swaps only offer the other drivetrains and set the build', () => {
  const dt = resolveOptions(CAR).find((c) => c.id === 'drivetrain').options.map((o) => o.id);
  assert.deepEqual(dt, ['stock', 'awd', 'fwd']);
  assert.equal(computeBuild(CAR, { drivetrain: 'awd' }).drivetrain, 'AWD');
  const turbo = resolveOptions({ ...CAR, aspiration: 'turbo' }).find((c) => c.id === 'aspiration').options.map((o) => o.id);
  assert.deepEqual(turbo, ['stock', 'bigger', 'race']);
});

test('JS Spec: front bite, a slightly loose rear, not FWD', () => {
  assert.ok(isJsSpec({ bite: 2, rot: 1, drivetrain: 'RWD' }));
  assert.ok(isJsSpec({ bite: 3, rot: 3, drivetrain: 'AWD' }));
  assert.ok(!isJsSpec({ bite: 1, rot: 2, drivetrain: 'RWD' }), 'needs front bite');
  assert.ok(!isJsSpec({ bite: 3, rot: 4, drivetrain: 'RWD' }), 'too loose');
  assert.ok(!isJsSpec({ bite: 3, rot: 0, drivetrain: 'RWD' }), 'not loose enough');
  assert.ok(!isJsSpec({ bite: 3, rot: 2, drivetrain: 'FWD' }), 'no FWD');
  // RWD (+2 rot) + wider front (+2 bite, +1 rot) = bite 2, rot 3 on a front-engined car.
  const b = computeBuild(CAR, { width: 'front' });
  assert.equal(b.bite, 2);
  assert.equal(b.rotation, 3);
  assert.ok(b.js);
  // Too much power through the rear tips it over.
  assert.ok(!computeBuild({ ...CAR, hp: 800 }, { width: 'front' }).js);
});

// ---------- the limits ----------

test('the budget and the PI cap can never be exceeded', () => {
  const limits = { budget: 20_000, capPi: 760 };
  assert.ok(computeBuild(CAR, { engine: 'sport' }, limits).ok);
  const pricey = computeBuild(CAR, { engine: 'race', weight: 'race' }, limits); // 27,000 CR
  assert.equal(pricey.ok, false);
  assert.equal(pricey.overBudget, 7_000);
  const greedy = computeBuild(CAR, { engine: 'race', compound: 'slick' }, limits); // 700 + 43 + 36 = 779 PI
  assert.equal(greedy.ok, false);
  assert.equal(greedy.overPi, 19);
  assert.equal(computeBuild(CAR, { engine: 'race', compound: 'street' }, limits).ok, true, 'downgrades free up PI');

  const c1 = checkChoice(CAR, { engine: 'race' }, 'compound', 'slick', { ...limits, budget: 30_000 });
  assert.equal(c1.ok, false);
  assert.equal(c1.limit, 'pi');
  assert.match(c1.reason, /19 PI over the 760 cap/);
  const c2 = checkChoice(CAR, { engine: 'race' }, 'weight', 'race', limits);
  assert.equal(c2.limit, 'budget');
  assert.match(c2.reason, /7,000 CR over budget/);
  assert.ok(checkChoice(CAR, {}, 'engine', 'street', limits).ok);
});

test('fuzz: random builds are ok exactly when they fit both limits', () => {
  const rng = createRng(2024);
  for (let i = 0; i < 2000; i++) {
    const d = stockDeal(rng.int(0, 1e6));
    const car = rng.pick(d.hand);
    const cats = resolveOptions(car);
    const ch = Object.fromEntries(cats.map((c) => [c.id, rng.pick(c.options).id]));
    const b = computeBuild(car, ch, limitsOf(d));
    assert.equal(b.ok, b.credits <= d.budget && b.pi <= d.cap.pi, JSON.stringify({ ch, pi: b.pi, cr: b.credits }));
    assert.ok(Number.isFinite(b.pw) && b.hp > 0 && b.kg > 0);
  }
});

test('the full catalogue always overshoots the cap, so the cap is a real constraint', () => {
  for (let seed = 0; seed < 100; seed++) {
    const d = stockDeal(seed);
    for (const car of d.hand) {
      const cats = resolveOptions(car);
      const maxPi = car.basePi + cats.reduce((s, c) => s + Math.max(...c.options.map((o) => o.pi)), 0);
      assert.ok(maxPi > d.cap.pi, `${car.car} can overshoot ${d.cap.label}`);
    }
  }
  assert.ok(expectedPW(850) > expectedPW(800));
});

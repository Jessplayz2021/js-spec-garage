// The prediction model and the board placement, against a snapshot of the real Matsumi board.
import './fixtures/no-real-apps.mjs'; // never a real app or the internet
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { fitModel, isotonicMedian, curveAt, bandAt, predict, placement, adjustments, cleanRuns, quantile, curvePoints, BAND_FLOOR_S } from '../lib/model.mjs';
import { computeBuild } from '../lib/garage.mjs';
import { expectedPW } from '../lib/classes.mjs';

const RUNS = JSON.parse(fs.readFileSync(new URL('./fixtures/runs.json', import.meta.url), 'utf8'));
const MODEL = fitModel(RUNS);

test('the snapshot is the real board: 99 runs, 1:48.180 down to 3:27.186', () => {
  const runs = cleanRuns(RUNS);
  assert.equal(runs.length, 99);
  assert.equal(Math.min(...runs.map((r) => r.t)), 108.18);
  assert.equal(Math.max(...runs.map((r) => r.t)), 207.186);
});

test('isotonic median: monotonic, robust to an outlier, exact on clean data', () => {
  const clean = [{ pi: 100, t: 200 }, { pi: 200, t: 180 }, { pi: 300, t: 160 }];
  assert.deepEqual(isotonicMedian(clean).map((k) => k.t), [200, 180, 160]);
  // A slow sleeper at high PI gets pooled, not followed.
  const k = isotonicMedian([...clean, { pi: 400, t: 150 }, { pi: 410, t: 190 }, { pi: 420, t: 148 }, { pi: 430, t: 147 }]);
  for (let i = 1; i < k.length; i++) assert.ok(k[i].t < k[i - 1].t && k[i].pi > k[i - 1].pi);
  assert.ok(k.at(-1).t <= 150, 'the median ignores the 190 s outlier');
});

test('the fitted curve is monotonic: more PI is never slower', () => {
  let prev = Infinity;
  for (let pi = 100; pi <= 999; pi++) {
    const t = curveAt(MODEL.knots, pi);
    assert.ok(Number.isFinite(t));
    assert.ok(t <= prev + 1e-9, `PI ${pi}: ${t} > ${prev}`);
    prev = t;
  }
  const pts = curvePoints(MODEL);
  assert.equal(pts[0].pi, 100);
  assert.equal(pts.at(-1).pi, 999);
});

test('sensible error on the real runs (leave-one-out, not just in-sample)', () => {
  const m = MODEL.metrics;
  assert.equal(MODEL.n, 99);
  assert.ok(m.looMae < 3.0, `LOO MAE ${m.looMae}s`);
  assert.ok(m.looMedianAe < 2.0, `LOO median ${m.looMedianAe}s`);
  assert.ok(m.looMaePct < 2.5, `LOO MAE ${m.looMaePct}%`);
  assert.ok(m.inSampleMae <= m.looMae, 'in-sample is never worse than out-of-sample');
  assert.ok(m.looMae < m.flatLooMae / 3, 'far better than ignoring PI');
  assert.ok(Math.abs(m.looBias) < 1, `bias ${m.looBias}`);
  // Spot checks against the board: S2 ~ 2:17-2:20 around 820-850, R ~ 2:05-2:10 near 920.
  assert.ok(curveAt(MODEL.knots, 830) > 137 && curveAt(MODEL.knots, 830) < 143);
  assert.ok(curveAt(MODEL.knots, 920) > 124 && curveAt(MODEL.knots, 920) < 131);
  assert.ok(curveAt(MODEL.knots, 999) > 108 && curveAt(MODEL.knots, 999) < 117);
});

test('bands: honest width, local, floored, and they cover roughly 80% of real runs', () => {
  for (const pi of [400, 650, 780, 830, 900, 999]) {
    const b = bandAt(MODEL, pi);
    assert.ok(b >= BAND_FLOOR_S && b < 8, `band at ${pi}: ${b}`);
  }
  // Dense S2 data -> tighter than the sparse low-PI end.
  assert.ok(bandAt(MODEL, 840) < bandAt(MODEL, 500));
  const cov = MODEL.metrics.bandCoverage;
  assert.ok(cov >= 0.65 && cov <= 0.92, `coverage ${cov}`);
  assert.equal(quantile([1, 2, 3, 4, 5], 0.5), 3);
});

const CAR = { key: 't', car: 'Test', basePi: 760, hp: 520, kg: 1400, frontPct: 53, drivetrain: 'RWD', aspiration: 'na' };

test('predict: base curve plus documented adjustments, band widens with them', () => {
  const b = computeBuild(CAR, { compound: 'semi', width: 'front', aero: 'splitter' });
  const p = predict(MODEL, b);
  const base = curveAt(MODEL.knots, b.pi);
  assert.equal(p.baseMs, Math.round(base * 1000));
  const pct = p.adjustments.reduce((s, a) => s + a.pct, 0);
  assert.ok(Math.abs(p.ms - Math.round(base * (1 + pct / 100) * 1000)) <= 1);
  assert.ok(p.bandMs >= p.curveBandMs);
  assert.equal(p.loMs, p.ms - p.bandMs);
  assert.equal(p.hiMs, p.ms + p.bandMs);
  for (const a of p.adjustments) assert.ok(a.label && a.why && Number.isFinite(a.pct));
});

test('adjustments point the right way', () => {
  const mk = (over) => ({ pi: 850, hp: Math.round(expectedPW(850) * 1.05 * 1.4), kg: 1400, drivetrain: 'RWD', compound: 'semi', aero: 'full', rotation: 2, js: false, ...over });
  const pct = (b) => adjustments(b).reduce((s, a) => s + a.pct, 0);
  assert.ok(pct(mk({ drivetrain: 'AWD' })) < pct(mk({})), 'AWD helps on a climb');
  assert.ok(pct(mk({ drivetrain: 'FWD' })) > pct(mk({})), 'FWD hurts');
  assert.ok(pct(mk({ compound: 'slick' })) < pct(mk({ compound: 'street' })));
  assert.ok(pct(mk({ aero: 'none' })) > pct(mk({ aero: 'full' })), 'no aero costs time at S2');
  assert.ok(pct(mk({ js: true })) < pct(mk({})), 'JS Spec driver factor');
  assert.ok(pct(mk({ rotation: 6 })) > pct(mk({})), 'too loose');
  assert.ok(pct(mk({ hp: 400 })) > pct(mk({})), 'short on power');
  assert.ok(pct(mk({ hp: 1600 })) > pct(mk({})), 'power-heavy');
  assert.equal(adjustments(mk({})).find((a) => a.id === 'power'), undefined, 'balanced power has no penalty');
});

test('board placement: overall, class, gaps and neighbours', () => {
  const runs = [
    { car: 'A', class: 'S1', pi: 790, timeMs: 140_000 },
    { car: 'B', class: 'S1', pi: 780, timeMs: 145_000 },
    { car: 'C', class: 'S2', pi: 850, timeMs: 135_000 },
    { car: 'D', class: 'S1', pi: 770, timeMs: 150_000 },
  ];
  const p = placement(runs, 142_000, 'S1');
  assert.equal(p.overall, 3);
  assert.equal(p.overallOf, 5);
  assert.equal(p.classPos, 2);
  assert.equal(p.classOf, 4);
  assert.equal(p.recordMs, 135_000);
  assert.equal(p.gapToRecordMs, 7_000);
  assert.equal(p.gapToClassMs, 2_000);
  assert.deepEqual(p.neighbours.map((n) => n.you ? 'YOU' : n.car), ['C', 'A', 'YOU', 'B', 'D']);
  assert.deepEqual(p.neighbours.map((n) => n.rank), [1, 2, 3, 4, 5]);
  // Ties go behind the existing run; a new record is #1.
  assert.equal(placement(runs, 140_000, 'S1').overall, 3);
  assert.equal(placement(runs, 100_000, 'S1').overall, 1);
  assert.equal(placement(runs, 100_000, 'S1').neighbours[0].you, true);
  assert.equal(placement(runs, 999_000, 'X').classPos, 1);
});

test('placement on the real board: a 1:47 build is the new record, 3:30 is last', () => {
  assert.equal(placement(RUNS, 107_000, 'X').overall, 1);
  assert.equal(placement(RUNS, 210_000, 'D').overall, 100);
});

test('fitModel refuses an empty board', () => {
  assert.throws(() => fitModel({ runs: [] }), /at least 5 runs/);
});

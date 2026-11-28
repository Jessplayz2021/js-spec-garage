// The Matsumi Climb prediction. Pure functions, no I/O, no black boxes.
//
// 1. Base curve: time against PI, fitted on your real runs with *median isotonic regression*
//    (pool-adjacent-violators, pooling by median instead of mean). It's monotonic by
//    construction - more PI is never slower - and a median shrugs off the odd sleeper build.
//    Between fitted blocks the curve is a straight line; below the lowest PI it carries on
//    with the first segment's slope; above the highest it stays flat.
// 2. Adjustments: documented percentage nudges for drivetrain, power-to-weight balance, tyre
//    compound, aero and handling balance. Your board has no drivetrain/power data, so these
//    are priors, not fitted - and the band widens to say so.
// 3. Band: leave-one-out residuals of the runs nearest in PI. "±" is the 80th percentile of
//    how far off the curve was on those runs, plus half of the total adjustment.

import { classForPi, tierOf, expectedPW, clamp } from './classes.mjs';

export const BAND_NEIGHBOURS = 20;
export const BAND_QUANTILE = 0.8;
export const BAND_FLOOR_S = 0.75;
export const ADJ_LIMIT_PCT = 6;

const median = (values) => {
  const s = values.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export function quantile(values, q) {
  if (!values.length) return NaN;
  const s = values.slice().sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

/** Valid runs only, as { car, class, pi, t } with t in seconds. */
export function cleanRuns(input) {
  const runs = Array.isArray(input) ? input : Array.isArray(input?.runs) ? input.runs : [];
  return runs
    .filter((r) => r && Number.isInteger(Number(r.pi)) && Number(r.pi) >= 100 && Number(r.pi) <= 999 && Number(r.timeMs) >= 30_000 && Number(r.timeMs) <= 1_800_000)
    .map((r) => ({ car: String(r.car ?? ''), class: String(r.class ?? '') || classForPi(Number(r.pi)), pi: Number(r.pi), t: Number(r.timeMs) / 1000 }));
}

/**
 * Median isotonic regression, decreasing in PI. Returns blocks sorted by PI:
 *   { pi (mean PI of the block), t (median time), n, piMin, piMax }
 * Block times strictly decrease as PI rises.
 */
export function isotonicMedian(points) {
  const groups = new Map();
  for (const p of points) {
    if (!groups.has(p.pi)) groups.set(p.pi, []);
    groups.get(p.pi).push(p.t);
  }
  const stack = [];
  for (const pi of [...groups.keys()].sort((a, b) => a - b)) {
    const ts = groups.get(pi);
    let block = { pis: ts.map(() => pi), ts: ts.slice(), v: median(ts) };
    // Time must fall as PI rises: merge while the previous block isn't slower than this one.
    while (stack.length && stack[stack.length - 1].v <= block.v) {
      const prev = stack.pop();
      const pis = prev.pis.concat(block.pis);
      const tsAll = prev.ts.concat(block.ts);
      block = { pis, ts: tsAll, v: median(tsAll) };
    }
    stack.push(block);
  }
  return stack.map((b) => ({
    pi: b.pis.reduce((s, x) => s + x, 0) / b.pis.length,
    t: b.v,
    n: b.ts.length,
    piMin: Math.min(...b.pis),
    piMax: Math.max(...b.pis),
  }));
}

/** Base-curve time (seconds) at a PI, from fitted knots. */
export function curveAt(knots, pi) {
  if (!knots.length) return NaN;
  if (knots.length === 1) return knots[0].t;
  const first = knots[0];
  if (pi <= first.pi) {
    const slope = Math.min(-0.02, (knots[1].t - first.t) / (knots[1].pi - first.pi));
    return first.t + slope * (pi - first.pi);
  }
  const last = knots[knots.length - 1];
  if (pi >= last.pi) return last.t;
  for (let i = 1; i < knots.length; i++) {
    const a = knots[i - 1];
    const b = knots[i];
    if (pi <= b.pi) return a.t + ((pi - a.pi) / (b.pi - a.pi)) * (b.t - a.t);
  }
  return last.t;
}

/** Plain least-squares line, only used as a yardstick in "About the model". */
function linearFit(points) {
  const n = points.length;
  const mx = points.reduce((s, p) => s + p.pi, 0) / n;
  const my = points.reduce((s, p) => s + p.t, 0) / n;
  let sxy = 0;
  let sxx = 0;
  for (const p of points) {
    sxy += (p.pi - mx) * (p.t - my);
    sxx += (p.pi - mx) ** 2;
  }
  const slope = sxx ? sxy / sxx : 0;
  return (pi) => my + slope * (pi - mx);
}

/** Fit the model on board runs. The result is plain JSON, safe to send to the browser. */
export function fitModel(input) {
  const points = cleanRuns(input);
  if (points.length < 5) throw Object.assign(new Error('The prediction needs at least 5 runs on your Matsumi board.'), { status: 409 });
  const knots = isotonicMedian(points);

  // Leave-one-out: refit without each run and see how far off the curve is for it.
  const loo = points.map((p, i) => {
    const others = points.filter((_, j) => j !== i);
    const pred = curveAt(isotonicMedian(others), p.pi);
    const line = linearFit(others)(p.pi);
    const others2 = others.map((o) => o.t);
    return { ...p, fit: curveAt(knots, p.pi), loo: pred, res: p.t - pred, lineRes: p.t - line, flatRes: p.t - median(others2) };
  });

  const model = {
    version: 1,
    n: points.length,
    knots: knots.map((k) => ({ pi: Number(k.pi.toFixed(2)), t: Number(k.t.toFixed(3)), n: k.n, piMin: k.piMin, piMax: k.piMax })),
    points: loo.map((p) => ({ car: p.car, class: p.class, pi: p.pi, t: p.t, res: Number(p.res.toFixed(3)) })),
  };

  // Coverage: does each run's own band (built only from the *other* runs' residuals) contain it?
  let covered = 0;
  for (let i = 0; i < loo.length; i++) {
    const band = bandAt(model, loo[i].pi, i);
    if (Math.abs(loo[i].res) <= band) covered++;
  }
  const abs = (key) => loo.map((p) => Math.abs(p[key]));
  const mean = (arr) => arr.reduce((s, x) => s + x, 0) / arr.length;
  model.metrics = {
    inSampleMae: Number(mean(loo.map((p) => Math.abs(p.t - p.fit))).toFixed(3)),
    looMae: Number(mean(abs('res')).toFixed(3)),
    looMedianAe: Number(median(abs('res')).toFixed(3)),
    looRmse: Number(Math.sqrt(mean(loo.map((p) => p.res ** 2))).toFixed(3)),
    looBias: Number(median(loo.map((p) => p.res)).toFixed(3)),
    looP80: Number(quantile(abs('res'), 0.8).toFixed(3)),
    looMaePct: Number((mean(loo.map((p) => Math.abs(p.res) / p.t)) * 100).toFixed(2)),
    linearLooMae: Number(mean(abs('lineRes')).toFixed(3)),
    flatLooMae: Number(mean(abs('flatRes')).toFixed(3)),
    bandCoverage: Number((covered / loo.length).toFixed(3)),
  };
  return model;
}

/**
 * The ± band (seconds) at a PI: 80th percentile of |leave-one-out residual| over the
 * 20 runs nearest in PI, never under 0.75 s. `skip` leaves one run out (for coverage checks).
 */
export function bandAt(model, pi, skip = -1) {
  const near = model.points
    .map((p, i) => ({ d: Math.abs(p.pi - pi), r: Math.abs(p.res), i }))
    .filter((p) => p.i !== skip)
    .sort((a, b) => a.d - b.d || a.i - b.i)
    .slice(0, BAND_NEIGHBOURS)
    .map((p) => p.r);
  return Math.max(BAND_FLOOR_S, quantile(near, BAND_QUANTILE));
}

// ---------- adjustments ----------

const COMPOUND_PCT = { street: 1.5, sport: 0.6, semi: 0, slick: -0.5, rally: 2.0 };
//                     D-A    S1    S2    R     X
const AERO_PCT = {
  none: [0, 0.2, 0.5, 0.8, 1.0],
  front: [-0.1, -0.1, -0.1, 0, 0],
  rear: [0, -0.1, -0.2, -0.2, -0.3],
  full: [0.1, -0.2, -0.5, -0.7, -0.8],
};
const AWD_PCT = [-0.8, -0.6, -0.3, 0, 0];
export const PW_SWEET_SPOT = 1.05;

/**
 * Percentage nudges on top of the base curve (negative = faster). Each one says why.
 * The board's builds are the reference: semi-slicks, sensible aero, a balanced car.
 */
export function adjustments(build) {
  const t = tierOf(build.pi);
  const out = [];
  const add = (id, label, pct, why) => {
    const p = Number(pct.toFixed(2));
    if (p !== 0) out.push({ id, label, pct: p, why });
  };

  if (build.drivetrain === 'AWD') add('drivetrain', 'AWD traction', AWD_PCT[t], 'Hairpin exits on a climb reward traction, less so as the class goes up.');
  if (build.drivetrain === 'FWD') {
    const pw = build.hp / (build.kg / 1000);
    add('drivetrain', 'FWD torque steer', 0.6 + 1.2 * clamp((pw - 200) / 300, 0, 1), 'The front tyres steer and drive. Uphill, with power, they give up first.');
  }

  const ratio = build.hp / (build.kg / 1000) / expectedPW(build.pi);
  const pwPct = Math.min(2, 12 * Math.log(ratio / PW_SWEET_SPOT) ** 2);
  if (pwPct >= 0.05) {
    add('power', ratio > PW_SWEET_SPOT ? 'Power-heavy for its PI' : 'Short on power for its PI', pwPct,
      ratio > PW_SWEET_SPOT ? 'Too much power for the grip: it spins up out of the hairpins.' : 'Matsumi climbs. Not enough power and it bogs on the uphill drags.');
  }

  add('compound', `${{ street: 'Street', sport: 'Sport', semi: 'Semi-slick', slick: 'Slick', rally: 'Rally' }[build.compound] ?? 'Tyres'} tyres`, COMPOUND_PCT[build.compound] ?? 0,
    'Grip beyond what PI already counts. Your board was mostly set on semi-slicks.');

  add('aero', { none: 'No aero', front: 'Front splitter', rear: 'Rear wing', full: 'Full race aero' }[build.aero] ?? 'Aero', (AERO_PCT[build.aero] ?? AERO_PCT.none)[t],
    t >= 2 ? 'From S2 up the fast sweepers pay for downforce.' : 'Below S2 the corners are too slow for aero to do much.');

  if (build.rotation >= 5) add('balance', 'Rear problems (the bad kind)', 0.8, 'Rotation 5+: you spend the run catching it.');
  else if (build.rotation <= -2) add('balance', 'Pushes wide', 0.5, 'Rotation −2 or less: the nose washes out of every hairpin.');
  if (build.js) add('js', 'JS Spec driver factor', -0.4, 'Front grip, rear problems: the build you actually drive best.');
  return out;
}

/** Predict a build's Matsumi time with its band. */
export function predict(model, build) {
  const baseS = curveAt(model.knots, build.pi);
  const adj = adjustments(build);
  const rawPct = adj.reduce((s, a) => s + a.pct, 0);
  const adjPct = clamp(rawPct, -ADJ_LIMIT_PCT, ADJ_LIMIT_PCT);
  const s = baseS * (1 + adjPct / 100);
  const curveBand = bandAt(model, build.pi);
  const band = curveBand + Math.abs(s - baseS) * 0.5;
  return {
    baseMs: Math.round(baseS * 1000),
    ms: Math.round(s * 1000),
    bandMs: Math.round(band * 1000),
    curveBandMs: Math.round(curveBand * 1000),
    loMs: Math.round((s - band) * 1000),
    hiMs: Math.round((s + band) * 1000),
    adjPct: Number(adjPct.toFixed(2)),
    adjustments: adj,
  };
}

/** Where a time lands on the real board: overall, in class, gaps and the neighbouring runs. */
export function placement(runsInput, ms, cls) {
  const runs = cleanRuns(runsInput).map((r) => ({ ...r, ms: Math.round(r.t * 1000) })).sort((a, b) => a.ms - b.ms);
  // A tie goes behind the run that set the time first.
  const overall = 1 + runs.filter((r) => r.ms <= ms).length;
  const inClass = runs.filter((r) => r.class === cls);
  const classPos = 1 + inClass.filter((r) => r.ms <= ms).length;
  const recordMs = runs[0]?.ms ?? null;
  const classBestMs = inClass[0]?.ms ?? null;
  const i = overall - 1;
  const neighbours = [
    ...runs.slice(Math.max(0, i - 2), i).map((r, k, arr) => ({ rank: i - arr.length + k + 1, car: r.car, class: r.class, pi: r.pi, ms: r.ms })),
    { you: true, rank: overall, ms, class: cls },
    ...runs.slice(i, i + 2).map((r, k) => ({ rank: overall + k + 1, car: r.car, class: r.class, pi: r.pi, ms: r.ms })),
  ];
  return {
    overall,
    overallOf: runs.length + 1,
    cls,
    classPos,
    classOf: inClass.length + 1,
    recordMs,
    gapToRecordMs: recordMs === null ? null : ms - recordMs,
    classBestMs,
    gapToClassMs: classBestMs === null ? null : ms - classBestMs,
    neighbours,
  };
}

/** Points along the curve for the chart in "About the model". */
export function curvePoints(model, from = 100, to = 999, step = 10) {
  const out = [];
  for (let pi = from; pi <= to; pi += step) out.push({ pi, t: Number(curveAt(model.knots, pi).toFixed(3)) });
  if (out[out.length - 1].pi !== to) out.push({ pi: to, t: Number(curveAt(model.knots, to).toFixed(3)) });
  return out;
}

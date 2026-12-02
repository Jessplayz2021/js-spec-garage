// A build's real in-game PI (js-spec-idm#90). Pure functions, shared by the server and the browser.
//
// Garage predicts a build's PI from the base PI plus each part's PI (lib/garage.mjs). The game can
// say a few PI different, and at a class edge that matters: Garage's S1 800 can be the game's S2 803.
// So a build (the one on the build screen, or a locked-in draft) can carry the game's own number:
//
//   record = { pi, cls, predictedPi, predictedCls, gap, source: 'manual' | 'telemetry', at,
//              car, for: <fingerprint of the build it was read from>, staleAt, pairId }
//
// While the record is current it is the build's PI: the PI meter, class, cap and over/under checks
// all use it, and the prediction and the gap stay on show. Once anything about the build changes
// (any part, the car, its drivetrain, its stock specs) the record is stale: it no longer drives
// any check, and the page shows it greyed out with a prompt to read it off the game again. Staleness
// sticks (`staleAt`): changing a part back doesn't make an old number current again.
//
// Nothing here changes how Garage predicts PI. Each saved pair (real vs predicted, with the parts
// fitted) is only recorded, for the Parts data page and the model rework in js-spec-idm#32.

import { computeBuild, checkChoice, normaliseChoices, resolveOptions } from './garage.mjs';
import { classForPi, CLASSES } from './classes.mjs';

export const REAL_PI_MIN = 100;
export const REAL_PI_MAX = 999;
export const REAL_PI_SOURCES = ['manual', 'telemetry'];
export const TELEMETRY_WINDOW_MS = 10 * 60_000; // a Data Out sighting this recent can be offered
export const PAIRS_CAP = 1000; // newest real-vs-predicted pairs kept in data/garage.json

const keyOf = (name) => String(name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const signed = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : '±0');

/**
 * Check a typed-in real PI. `cls` is optional; when it's given it must be the class that PI is in
 * (803 is S2, not S1), which catches a misread digit. Returns { ok, pi, cls } or { ok: false, error }.
 */
export function validateRealPi(input) {
  const raw = input?.pi;
  const pi = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\s*\d{1,4}\s*$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(pi) || pi < REAL_PI_MIN || pi > REAL_PI_MAX) {
    return { ok: false, error: `The real PI is a whole number from ${REAL_PI_MIN} to ${REAL_PI_MAX}, as the game shows it.` };
  }
  const cls = classForPi(pi);
  const given = input?.cls;
  if (given !== undefined && given !== null && String(given).trim() !== '') {
    const want = String(given).trim().toUpperCase();
    if (!CLASSES.includes(want)) return { ok: false, error: 'That class isn\'t one of D, C, B, A, S1, S2, R or X.' };
    if (want !== cls) return { ok: false, error: `${pi} is ${cls} in the game, not ${want}. Check the number.` };
  }
  return { ok: true, pi, cls };
}

/**
 * Everything that decides a build's PI: the car (and what Garage knows about it stock) and every
 * part choice. Two builds with the same fingerprint are the same build in the game.
 */
export function buildFingerprint(car, choices) {
  const picked = normaliseChoices(car, choices);
  return {
    car: keyOf(car?.car),
    basePi: car?.basePi ?? null,
    drivetrain: car?.drivetrain ?? null,
    aspiration: car?.aspiration ?? null,
    choices: Object.fromEntries(Object.keys(picked).sort().map((k) => [k, picked[k]])),
  };
}

export function sameFingerprint(a, b) {
  if (!a || !b) return false;
  if (a.car !== b.car || a.basePi !== b.basePi || a.drivetrain !== b.drivetrain || a.aspiration !== b.aspiration) return false;
  const ka = Object.keys(a.choices ?? {}).sort();
  const kb = Object.keys(b.choices ?? {}).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && a.choices[k] === b.choices[k]);
}

/**
 * How a record stands against the build on show:
 *   'none'     no record
 *   'other'    a record for a different car (not shown on this build)
 *   'stale'    this car, but the build changed since the number was read (or it was marked stale)
 *   'current'  this exact build: the record is its PI
 */
export function realPiState(rec, car, choices) {
  if (!rec || !Number.isInteger(rec.pi)) return 'none';
  if (!car || keyOf(car.car) !== rec.for?.car) return 'other';
  if (rec.staleAt) return 'stale';
  return sameFingerprint(rec.for, buildFingerprint(car, choices)) ? 'current' : 'stale';
}

/** A new record for this car and build, read as `pi` from `source`. `predictedPi` is Garage's PI for it. */
export function makeRealPi({ car, choices, pi, source, at, predictedPi, pairId = null }) {
  return {
    pi,
    cls: classForPi(pi),
    predictedPi,
    predictedCls: classForPi(predictedPi),
    gap: pi - predictedPi,
    source: REAL_PI_SOURCES.includes(source) ? source : 'manual',
    at,
    car: car.car,
    for: buildFingerprint(car, choices),
    staleAt: null,
    pairId,
  };
}

/**
 * The build as the page and the checks should see it. With a current record, PI, class, PI left,
 * over/under and `ok` come from the game's number; `predictedPi` and `piGap` keep Garage's figure
 * and the gap. Anything else (stale, other, none) is Garage's prediction, unchanged.
 * Power, weight, the time prediction and the rest are never touched.
 */
export function applyRealPi(build, rec, state) {
  if (state !== 'current' || !rec) return { ...build, piSource: 'garage', predictedPi: build.pi, predictedClass: build.piClass };
  const pi = rec.pi;
  const cap = build.capPi ?? 999;
  const floor = build.floorPi ?? 100;
  const overPi = Math.max(0, pi - cap);
  const underPi = Math.max(0, floor - pi);
  const out = {
    ...build,
    pi,
    piClass: classForPi(pi),
    piLeft: cap - pi,
    overPi,
    piSource: 'game',
    predictedPi: build.pi,
    predictedClass: build.piClass,
    piGap: pi - build.pi,
    ok: (build.overBudget ?? 0) === 0 && overPi === 0 && underPi === 0 && pi >= 100,
  };
  if (build.floorPi !== undefined) out.underPi = underPi;
  if (build.respec && Number.isFinite(build.currentPi)) out.piChange = pi - build.currentPi;
  return out;
}

/**
 * A locked-in draft as it should be shown: its build with the game's PI when it has one. Scoring a
 * result uses draftAtLockIn instead, so a number set after lock-in can't change it.
 */
export function draftWithRealPi(d) {
  if (!d?.realPi) return d;
  const state = realPiState(d.realPi, d.car, d.choices);
  return { ...d, build: applyRealPi(d.build, d.realPi, state), realPiState: state };
}

/**
 * The PI a locked-in draft is scored with (its board placement and its achievements): the one known
 * at lock-in, saved on the draft as `lockInPi`, like its predicted time. That's the game's number
 * when a current reading went with the draft, otherwise Garage's. A real PI set on the draft later
 * is shown for information only: it never moves a result into another class's board or trophies.
 *   -> { pi, cls, source: 'game' | 'garage', at }   (`at`: the reading's time, for the game's)
 */
export function lockInPi(d) {
  const garage = { pi: d.build.pi, cls: d.build.piClass, source: 'garage', at: null };
  const saved = d.lockInPi;
  const ok = (pi) => Number.isInteger(pi) && pi >= REAL_PI_MIN && pi <= REAL_PI_MAX;
  if (saved && typeof saved === 'object') {
    return saved.source === 'game' && ok(saved.pi) ? { pi: saved.pi, cls: classForPi(saved.pi), source: 'game', at: saved.at ?? null } : garage;
  }
  // A draft locked in before lockInPi was saved: a reading taken before the draft was made went
  // with it at lock-in; one taken afterwards didn't.
  const rec = d.realPi;
  const readAt = Date.parse(rec?.at ?? '');
  const madeAt = Date.parse(d.createdAt ?? '');
  if (rec && ok(rec.pi) && Number.isFinite(readAt) && Number.isFinite(madeAt) && readAt <= madeAt) {
    return { pi: rec.pi, cls: classForPi(rec.pi), source: 'game', at: rec.at };
  }
  return garage;
}

/** A locked-in draft as it's scored: its build with the PI known at lock-in (see lockInPi). */
export function draftAtLockIn(d) {
  const lock = lockInPi(d);
  const build = lock.source === 'game' ? applyRealPi(d.build, { pi: lock.pi }, 'current') : applyRealPi(d.build, null, 'none');
  return { ...d, build };
}

/** "Game 803 · Garage said 800 (+3)" */
export function gapLine(rec) {
  return `Game ${rec.pi} · Garage said ${rec.predictedPi} (${signed(rec.gap)})`;
}

/**
 * checkChoice (lib/garage.mjs) with the game's number in charge of PI. With a current record, the
 * PI after switching one part is an estimate: the game's PI now plus Garage's predicted change for
 * that part. It's refused when that estimate adds PI over the cap. Budget checks don't change.
 * Every answer with a current record carries `estimate` = { pi, cls, from, delta, over }.
 */
export function checkChoiceReal(car, choices, category, option, limits, rec, state) {
  const base = checkChoice(car, choices, category, option, limits);
  if (state !== 'current' || !rec) return base;
  if (base.limit === 'budget') return base;
  const now = computeBuild(car, choices, limits);
  const build = base.build;
  const delta = build.pi - now.pi;
  const pi = rec.pi + delta;
  const cap = build.capPi;
  const over = Math.max(0, pi - cap);
  const estimate = { pi, cls: classForPi(pi), from: rec.pi, delta, over };
  if (over && pi > rec.pi) {
    const nowOver = Math.max(0, rec.pi - cap);
    const reason = nowOver
      ? `That adds PI while the game's ${rec.pi} is still ${nowOver} over the ${cap} target.`
      : `That's about ${over} PI over the ${cap} cap (an estimate: the game's ${rec.pi} ${signed(delta)} for this part).`;
    return { ok: false, build, reason, limit: 'pi', estimate };
  }
  return { ok: true, build, estimate };
}

/**
 * "Use the game's PI": the newest Data Out sighting of this car (named through its ordinal link)
 * seen in the last `windowMs`, whose class matches the build's or is one class either side.
 * Returns { pi, cls, ordinal, seenAt, agoMs } or null. Only ever offered, never filled in.
 */
export function telemetryOffer(sightings, { car, cls, now, windowMs = TELEMETRY_WINDOW_MS }) {
  const key = keyOf(car);
  const ci = CLASSES.indexOf(cls);
  if (!key || ci === -1 || !Array.isArray(sightings)) return null;
  let best = null;
  for (const s of sightings) {
    if (!s?.car || keyOf(s.car.car) !== key) continue;
    if (!Number.isInteger(s.pi) || s.pi < REAL_PI_MIN || s.pi > REAL_PI_MAX) continue;
    const ms = Date.parse(s.lastSeen ?? '');
    if (!Number.isFinite(ms) || now - ms > windowMs || ms - now > 60_000) continue;
    if (Math.abs(CLASSES.indexOf(classForPi(s.pi)) - ci) > 1) continue;
    if (!best || ms > best.ms) best = { ms, s };
  }
  if (!best) return null;
  return { pi: best.s.pi, cls: classForPi(best.s.pi), ordinal: best.s.ordinal, seenAt: best.s.lastSeen, agoMs: Math.max(0, now - best.ms) };
}

/** "Engine: Race", one per part category that isn't stock, for the calibration record. */
export function fittedList(car, choices) {
  const picked = normaliseChoices(car, choices);
  const out = [];
  for (const cat of resolveOptions(car)) {
    const o = cat.options.find((x) => x.id === picked[cat.id]);
    if (o && o.id !== 'stock') out.push({ category: cat.id, option: o.id, label: `${cat.label}: ${o.label}` });
  }
  return out;
}

/** One real-vs-predicted pair for the Parts data page (js-spec-idm#32 calibration). */
export function makePair({ id, car, choices, game, rec, draftId = null }) {
  return {
    id,
    at: rec.at,
    car: car.car,
    carKey: keyOf(car.car),
    game: game ?? null,
    parts: fittedList(car, choices),
    predictedPi: rec.predictedPi,
    predictedCls: rec.predictedCls,
    realPi: rec.pi,
    realCls: rec.cls,
    gap: rec.gap,
    source: rec.source,
    draftId,
  };
}

/** Add a pair, keeping the newest `cap`. */
export function addPair(list, pair, cap = PAIRS_CAP) {
  list.push(pair);
  if (list.length > cap) list.splice(0, list.length - cap);
  return pair;
}

/** Pairs grouped per car for the Parts data page: newest first, with the average gap of the ones not cleared. */
export function pairsByCar(pairs) {
  const groups = new Map();
  for (const p of Array.isArray(pairs) ? pairs : []) {
    if (!p || typeof p !== 'object') continue;
    const key = p.carKey || keyOf(p.car);
    if (!groups.has(key)) groups.set(key, { key, car: p.car, rows: [] });
    groups.get(key).rows.push(p);
  }
  return [...groups.values()].map((g) => {
    const rows = g.rows.slice().sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
    const kept = rows.filter((r) => !r.cleared && Number.isFinite(r.gap));
    const meanGap = kept.length ? Number((kept.reduce((s, r) => s + r.gap, 0) / kept.length).toFixed(1)) : null;
    return { key: g.key, car: rows[0]?.car ?? g.car, rows, meanGap };
  }).sort((a, b) => String(a.car).localeCompare(String(b.car)));
}

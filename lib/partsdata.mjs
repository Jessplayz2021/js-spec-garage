// Real FH6 part prices and PI, collected from upgrade-shop screenshots (or typed in), kept in
// data/parts-observed.json. Pure functions on the file's data, plus the comparison with Garage's
// current model. Collecting only: nothing here changes how Garage prices or predicts a build.
//
//   { version: 1, seeded: [...ids],
//     cars: { <car key>: { car, stockClass, stockPi, parts: { <part|level>: { part, level, observations: [
//       { at, source, file, priceCr, effect, piAfter, classAfter, piDelta, note } ] } } } },
//     review: [ { id, at, file, parsed, reasons } ] }    <- screenshots that need a look

import { resolveOptions } from './garage.mjs';
import { classForPi } from './classes.mjs';

export const OBS_PER_PART = 100;
export const REVIEW_CAP = 200;
export const carKeyOf = (name) => String(name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
export const partKeyOf = (part, level = '') => `${String(part).trim().toLowerCase().replace(/\s+/g, ' ')}|${String(level ?? '').trim().toLowerCase()}`;

export const emptyParts = () => ({ version: 1, seeded: [], cars: {}, review: [] });
export function normaliseParts(raw) {
  const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  return {
    version: 1,
    seeded: Array.isArray(raw?.seeded) ? raw.seeded.filter((s) => typeof s === 'string') : [],
    cars: obj(raw?.cars),
    review: Array.isArray(raw?.review) ? raw.review : [],
  };
}

/** Add one observation under its car and part. Returns the stored observation. */
export function addObservation(data, obs, { at, source, file = '' }) {
  const ck = carKeyOf(obs.car);
  const car = (data.cars[ck] ??= { car: obs.car, stockClass: obs.stockClass || classForPi(obs.stockPi), stockPi: obs.stockPi, parts: {} });
  if (Number.isInteger(obs.stockPi)) { car.stockPi = obs.stockPi; car.stockClass = classForPi(obs.stockPi); }
  const pk = partKeyOf(obs.part, obs.level);
  const part = (car.parts[pk] ??= { part: obs.part, level: obs.level ?? '', observations: [] });
  const row = {
    at,
    source,
    file: String(file ?? '').slice(0, 200),
    priceCr: obs.priceCr ?? null,
    effect: obs.effect ?? null,
    piAfter: obs.piAfter ?? null,
    classAfter: obs.classAfter || (Number.isInteger(obs.piAfter) ? classForPi(obs.piAfter) : ''),
    piDelta: obs.piDelta ?? (Number.isInteger(obs.piAfter) && Number.isInteger(obs.stockPi) ? obs.piAfter - obs.stockPi : null),
  };
  if (obs.note) row.note = String(obs.note).slice(0, 200);
  part.observations.push(row);
  if (part.observations.length > OBS_PER_PART) part.observations.splice(0, part.observations.length - OBS_PER_PART);
  return row;
}

export function addReview(data, item) {
  data.review.push(item);
  if (data.review.length > REVIEW_CAP) data.review.splice(0, data.review.length - REVIEW_CAP);
  return item;
}

export function removeReview(data, id) {
  const i = data.review.findIndex((r) => r.id === id);
  return i === -1 ? null : data.review.splice(i, 1)[0];
}

// ---------- seed: the 2017 Ferrari J50 rows from js-spec-idm#32 (Jess's screenshots, 2 Dec 2026) ----------
// Each row is that one part fitted to the stock car (S1 772, RWD, twin-turbo V8).

export const J50_SEED_ID = 'idm-32-ferrari-j50-2026-12-02';
export const J50_SEED = Object.freeze({
  car: '2017 Ferrari J50',
  stockPi: 772,
  at: '2026-12-02T12:00:00.000Z',
  source: 'screenshot via chat',
  rows: Object.freeze([
    { part: 'Intake', level: 'Race', priceCr: 1800, effect: { hp: 18 }, piAfter: 775 },
    { part: 'Fuel System', level: 'Race', priceCr: 2200, effect: { hp: 27 }, piAfter: 776 },
    { part: 'Ignition', level: 'Race', priceCr: 1950, effect: { hp: 22 }, piAfter: 775 },
    { part: 'Exhaust', level: 'Race', priceCr: 2050, effect: { hp: 31 }, piAfter: 778 },
    { part: 'Valves', level: 'Race', priceCr: 4800, effect: { hp: 21 }, piAfter: 775 },
    { part: 'Twin Turbo', level: 'Race', priceCr: 5400, effect: { hp: 74 }, piAfter: 782 },
    { part: 'Intercooler', level: 'Race', priceCr: 2200, effect: { hp: 12 }, piAfter: 773 },
    { part: 'Flywheel', level: 'Race', priceCr: 2400, effect: { kg: -2 }, piAfter: 772 },
    { part: 'Weight Reduction', level: 'Race', priceCr: 2350, effect: { kg: -241 }, piAfter: 796 },
    { part: 'Front Anti-roll Bars', level: 'Race', priceCr: 1900, effect: null, piAfter: 772, note: 'Unlocks tuning.' },
    { part: 'Springs & Dampers', level: 'Race', priceCr: 2050, effect: { cm: -1.7 }, piAfter: 772, note: 'Ride height; unlocks tuning.' },
    { part: 'Clutch', level: 'Race', priceCr: 2250, effect: { s: 0 }, piAfter: 772, note: 'Shift time.' },
    { part: 'Transmission', level: 'Race', priceCr: 2400, effect: { s: -0.04 }, piAfter: 772, note: 'Shift time; unlocks gearing.' },
    { part: 'Driveline', level: 'Race', priceCr: 2100, effect: { kg: -2.4 }, piAfter: 772 },
    { part: 'Diff', level: 'Race', priceCr: 2250, effect: null, piAfter: 772, note: 'Unlocks diff tuning.' },
    { part: 'Race Tyre Compound', level: 'Semi-Slick', priceCr: 10000, effect: { grip: 0.07 }, piAfter: 788 },
    { part: 'Front Tyre Width', level: '275 mm', priceCr: 2800, effect: null, piAfter: 776, note: '275/30R20.' },
    { part: 'Rear Tyre Width', level: '335 mm', priceCr: 4000, effect: null, piAfter: 777, note: '335/25R20.' },
    { part: 'Front Track Width', level: 'Upgraded', priceCr: 300, effect: null, piAfter: 772 },
    { part: 'Rear Track Width', level: 'Upgraded', priceCr: 300, effect: null, piAfter: 772 },
    { part: 'Engine Swap: 6.3L V12 Hybrid', level: '', priceCr: 77500, effect: { hp: 355 }, piAfter: 808, note: 'Moves the car from S1 to S2.' },
    { part: 'Drivetrain', level: 'AWD', priceCr: 10000, effect: null, piAfter: 778, note: 'From RWD. Speed 8.5 to 6.0, acceleration 6.8 to 9.3, handling 6.7 to 6.3.' },
  ]),
});

/** Add the J50 seed once (it remembers that it did, so deleting rows later won't bring them back). */
export function applySeed(data, seed = J50_SEED, id = J50_SEED_ID) {
  if (data.seeded.includes(id)) return 0;
  for (const r of seed.rows) {
    addObservation(data, { car: seed.car, stockPi: seed.stockPi, ...r, classAfter: classForPi(r.piAfter), piDelta: r.piAfter - seed.stockPi }, { at: seed.at, source: seed.source });
  }
  data.seeded.push(id);
  return seed.rows.length;
}

// ---------- what Garage's current model says for the same part ----------

const LEVEL_OPTION = { street: 'street', sport: 'sport', race: 'race' };

/**
 * The closest option in lib/garage.mjs for an observed part, with Garage's price and PI for it.
 * `car` = { drivetrain, aspiration } (what Garage would assume). Returns null when Garage has
 * nothing like it (engine swaps, track width).
 *   { category, option, label, credits, pi, lumped }  lumped: Garage prices a whole category, not this one part
 */
export function garageEquivalent({ part, level }, car) {
  const p = String(part ?? '').toLowerCase();
  const lv = String(level ?? '').toLowerCase();
  const cats = resolveOptions({ drivetrain: car?.drivetrain ?? 'RWD', aspiration: car?.aspiration ?? 'na' });
  const pick = (category, option, lumped = false) => {
    const cat = cats.find((c) => c.id === category);
    const opt = cat?.options.find((o) => o.id === option);
    return opt ? { category, categoryLabel: cat.label, option, label: opt.label, credits: opt.credits, pi: opt.pi, lumped } : null;
  };
  const lvOpt = LEVEL_OPTION[lv] ?? null;
  if (/engine swap|track width/.test(p)) return null;
  if (/turbo|supercharg|centrifugal/.test(p)) {
    if ((car?.aspiration ?? 'na') === 'na') return pick('aspiration', /twin/.test(p) ? 'twin' : /super|centrifugal/.test(p) ? 'super' : 'turbo');
    return pick('aspiration', lv === 'race' ? 'race' : 'bigger');
  }
  if (/intake|fuel system|ignition|exhaust|valves|\bcam|displacement|piston|compression|intercooler|flywheel|\boil\b|cooling/.test(p)) return lvOpt ? pick('engine', lvOpt, true) : null;
  if (/weight reduction/.test(p)) return lvOpt ? pick('weight', lvOpt) : null;
  if (/compound/.test(p)) {
    const o = /semi/.test(lv) ? 'semi' : /slick/.test(lv) ? 'slick' : /rally/.test(lv) ? 'rally' : lv === 'street' ? 'street' : null;
    return o ? pick('compound', o) : null;
  }
  if (/(tyre|tire) width|tyres|tires/.test(p)) return pick('width', /rear/.test(p) ? 'rear' : 'front');
  if (/spring|damper|anti-?roll|brake/.test(p)) return pick('chassis', lv === 'race' ? 'race' : 'sport', true);
  if (/clutch|transmission|gearbox|driveline|diff/.test(p)) return pick('transmission', lv === 'race' ? 'race' : 'sport', true);
  if (/drivetrain/.test(p) && ['awd', 'rwd', 'fwd'].includes(lv)) return pick('drivetrain', lv);
  if (/bumper|splitter/.test(p)) return pick('aero', 'splitter');
  if (/wing|spoiler/.test(p)) return pick('aero', 'wing');
  return null;
}

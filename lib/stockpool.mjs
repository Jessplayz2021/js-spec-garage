// The cars a From-stock deal can draw from. Pure, no I/O.
//
// Sources, by key (the lower-cased name):
//   1. the FH6 car list (lib/fh6.mjs), when you've downloaded it: stock PI and class from the
//      official list, drivetrain guessed from the name and car type (marked as a guess)
//   2. your stock specs (data/garage.json): they win over the list, so a drivetrain you corrected
//      sticks; they also cover cars that aren't on the list at all
//   3. optionally, your Matsumi board cars you'll fill in as they're dealt ("needs stock specs")
//
// When board cars are included they are judged by their board PI, even once their specs are known,
// and the known-stock part of the pool leaves them out. That way typing in a car's specs mid-deal
// never changes which cars are in the hand.

import { carTraits } from './cars.mjs';
import { guessDrivetrain, decadeOf } from './fh6.mjs';
import { specKey } from './stockspecs.mjs';

/**
 * @param fh6      cars from loadFh6().cars
 * @param specs    { [key]: { car, stockPi, drivetrain, hp, kg } } from the store
 * @param board    board car sheets (lib/cars.mjs boardCars)
 * @param includeBoard   also deal board cars, filling in their specs when dealt
 * @param filters  { type, country, decade }: a car without that detail is left out when it's set
 */
export function stockPool({ fh6 = [], specs = {}, board = [], includeBoard = false, filters = {} } = {}) {
  const known = new Map();
  for (const c of fh6) {
    const key = specKey(c.name);
    const dt = guessDrivetrain(c.name, c.type);
    known.set(key, { key, car: c.name, stockPi: c.stockPI, drivetrain: dt.drivetrain, drivetrainSource: dt.source === 'name' ? 'name' : 'guess', type: c.type, country: c.country, year: c.year, source: 'fh6', hp: null, kg: null });
  }
  for (const [key, s] of Object.entries(specs ?? {})) {
    if (!s || !Number.isInteger(s.stockPi)) continue;
    const prev = known.get(key);
    known.set(key, {
      key,
      car: s.car,
      stockPi: s.stockPi,
      drivetrain: s.drivetrain,
      drivetrainSource: 'player',
      type: prev?.type ?? '',
      country: prev?.country ?? '',
      year: prev?.year ?? null,
      source: prev ? 'fh6+player' : 'player',
      hp: s.hp ?? null,
      kg: s.kg ?? null,
    });
  }
  const boardByKey = new Map(board.map((b) => [b.key, b]));
  const out = [];
  const add = (e, eligibleBy, b) => {
    const drivetrain = e?.drivetrain ?? b?.drivetrain ?? 'RWD';
    out.push({
      key: e?.key ?? b.key,
      car: e?.car ?? b.car,
      stockPi: e?.stockPi ?? null,
      drivetrain,
      drivetrainSource: e ? e.drivetrainSource : (b.drivetrainSource === 'recorded' ? 'recorded' : 'guess'),
      type: e?.type ?? '',
      country: e?.country ?? '',
      year: e?.year ?? b?.year ?? null,
      source: e?.source ?? 'needs-specs',
      hp: e?.hp ?? null,
      kg: e?.kg ?? null,
      board: b ? b.best : null,
      runCount: b?.runCount ?? 0,
      eligibleBy,
      traits: carTraits(e?.car ?? b.car, drivetrain),
    });
  };
  if (includeBoard) {
    for (const b of board) add(known.get(b.key), 'board', b);
    for (const e of known.values()) if (!boardByKey.has(e.key)) add(e, 'stock', null);
  } else {
    for (const e of known.values()) add(e, 'stock', boardByKey.get(e.key) ?? null);
  }
  const f = filters ?? {};
  const decade = f.decade === '' || f.decade === undefined || f.decade === null ? null : Number(f.decade);
  return out
    .filter((c) => (!f.type || c.type === f.type) && (!f.country || c.country === f.country) && (decade === null || decadeOf(c.year ?? c.traits.year) === decade))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/** Runs per class on the board: a From-stock cap is drawn from classes you actually race. */
export function classWeights(board) {
  const m = new Map();
  for (const c of board) m.set(c.best.class, (m.get(c.best.class) ?? 0) + c.runCount);
  return m;
}

// Turns the runs on your Matsumi board into draftable car sheets. Pure, no I/O.
//
// The board knows car, class, PI, time and (sometimes) drivetrain. It doesn't know power,
// weight or layout, so those come from a small documented lookup of the cars you actually
// race, with plain defaults for everything else:
//
//   drivetrain   recorded on the run  >  "RWD"/"AWD"/"FWD" written in that run's status or
//                notes  >  the lookup below  >  RWD
//   weight       lookup (kg) or 1,500 kg
//   front weight mid-engine 43% · rear-engine 39% · FWD 61% · trucks/SUVs 57% · otherwise 53%
//   aspiration   verified data (lib/verified.mjs) > lookup > naturally aspirated
//   character    0.88-1.12 from a hash of the name: some cars just carry more power for their PI
//
// Every guess is labelled as a guess in the UI.

import { hashString } from './rng.mjs';
import { classForPi, CLASSES } from './classes.mjs';
import { verifiedStock } from './verified.mjs';

export const carKey = (name) => String(name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

const DT = ['RWD', 'AWD', 'FWD'];

// [pattern, value] - first match wins.
const DRIVETRAIN_GUESS = [
  [/nsx-r/, 'RWD'],
  [/acura nsx|gt-r|golf r|\brs ?[346]\b|\bsti\b|wrx|evolution|lancer|stagea|pulsar|celica|turbo s|lp610|countach|murci|x5 ?m|x6 ?m|gr corolla|m5 cs|\bm8\b|bentley|f-250|super duty|\b918\b|c-x75|bmw v8|\bi8\b|mitsubishi gto/, 'AWD'],
  [/civic|focus st|\bpao\b|\bbmc\b/, 'FWD'],
];

const WEIGHT_GUESS = [
  [/787b/, 830], [/f40 competizione/, 1150], [/f40/, 1250], [/ccgt/, 1150], [/jesko/, 1420], [/agera/, 1400],
  [/\bw1\b/, 1400], [/\b918\b/, 1650], [/venom f5/, 1360], [/venom gt/, 1250], [/\bp1\b/, 1450], [/carrera gt/, 1380],
  [/765lt/, 1340], [/488|pista/, 1380], [/lambo|countach|lp610|murci/, 1550], [/saleen/, 1250], [/x5 ?m|x6 ?m/, 2300],
  [/bentley/, 2250], [/rs6/, 2050], [/lincoln/, 2450], [/f-250|super duty/, 3200], [/\bm8\b/, 1950], [/\bm5\b/, 1850],
  [/\bpao\b/, 740], [/trueno|ae86/, 950], [/fridge|\bbmc\b/, 900], [/civic/, 1100], [/s2000/, 1250], [/rx-7/, 1250],
  [/silvia/, 1250], [/celica/, 1380], [/evolution|lancer/, 1400], [/focus st/, 1430], [/golf/, 1450], [/gr corolla/, 1470],
  [/nsx-r/, 1270], [/nsx/, 1720], [/\bm1\b/, 1300], [/viper/, 1520], [/corvette/, 1530], [/camaro/, 1730],
  [/mustang|shelby|dark horse/, 1750], [/challanger|challenger|demon/, 1950], [/gto/, 1700], [/giulia/, 1580],
  [/sl65/, 2050], [/cadillac/, 1880], [/stagea/, 1600], [/pulsar/, 1230], [/\bsti\b|wrx/, 1500], [/r33/, 1540],
];

const MID_ENGINE = /787b|f40|ccgt|koenigsegg|agera|jesko|\bw1\b|\bp1\b|765lt|mclaren|\b918\b|carrera gt|488|pista|lambo|countach|lp610|murci|saleen|nsx|c-x75|\bm1\b|\bi8\b|bmw v8|venom|ford gt\b/;
const REAR_ENGINE = /911|\bgt3\b|gt3 ?rs|gt2|turbo s|porsche/;
const HEAVY_NOSE = /x5 ?m|x6 ?m|f-250|super duty|bentley|lincoln|rs6/;

const ASPIRATION_GUESS = [
  [/demon|gt500|zr1|ct5|blackwing|z06|hsv|challanger|challenger/, 'supercharged'],
  [/gt-r|golf r|\brs ?[346]\b|\bsti\b|wrx|evolution|lancer|stagea|pulsar|celica|turbo|f40|\bm4\b|m5 cs|\bm8\b|x5 ?m|x6 ?m|agera|jesko|gt2|focus st|gr corolla|silvia|mitsubishi gto|venom|765lt|488|pista|giulia|\bp1\b|\bw1\b|sl65|ford gt\b|bmw v8|\bi8\b|acura nsx|2\.0t|c-x75|deberti mustang|bentley|f-250|super duty/, 'turbo'],
];

const YEAR_GUESS = [[/ae86|trueno/, 1985], [/787b/, 1991], [/f40/, 1989], [/\bpao\b/, 1989], [/countach/, 2021], [/carrera gt/, 2004], [/ccgt/, 2007], [/saleen/, 2002]];

const first = (rules, text, fallback) => rules.find(([re]) => re.test(text))?.[1] ?? fallback;

/** Model year from the name: "2017 ...", "'18", "94'", "03 Honda". Null when it can't tell. */
export function guessYear(name) {
  const s = String(name ?? '');
  const four = /\b(19[5-9]\d|20[0-4]\d)\b/.exec(s);
  if (four) return Number(four[1]);
  const two = /(?:^|\s)'?(\d{2})'?(?=\s|$)/.exec(s);
  if (two) {
    const n = Number(two[1]);
    return n > 40 ? 1900 + n : 2000 + n;
  }
  return first(YEAR_GUESS, s.toLowerCase(), null);
}

/** Drivetrain from the name alone (the lookup above), or null when the name doesn't say. */
export const drivetrainFromName = (name) => first(DRIVETRAIN_GUESS, carKey(name), null);

/**
 * Everything Garage guesses about a car from its name: weight, layout, aspiration, year and the
 * per-car "character" factor. Shared by board cars, FH6 list cars and your own stock specs.
 */
export function carTraits(name, drivetrain = 'RWD') {
  const lower = carKey(name);
  let frontPct = 53;
  if (drivetrain === 'FWD') frontPct = 61;
  else if (MID_ENGINE.test(lower)) frontPct = 43;
  else if (REAR_ENGINE.test(lower)) frontPct = 39;
  else if (HEAVY_NOSE.test(lower)) frontPct = 57;
  return {
    kg: first(WEIGHT_GUESS, lower, 1500),
    frontPct,
    aspiration: verifiedStock(name)?.aspiration ?? first(ASPIRATION_GUESS, lower, 'na'),
    year: guessYear(name),
    character: Number((0.88 + (hashString(`character:${lower}`) % 2401) / 10000).toFixed(4)),
  };
}

function drivetrainFromText(text) {
  const m = /\b(RWD|AWD|FWD)\b/i.exec(String(text ?? ''));
  return m ? m[1].toUpperCase() : '';
}

/**
 * One sheet per unique car, built from its fastest run (the build you're proudest of).
 * Runs can be an array or { runs: [...] }. Only runs the model can use count: PI 100-999 and a
 * time from 0:30 to 30:00 (as lib/model.mjs cleanRuns and the "log your time" form), so a typo'd
 * time on the board can't become a re-spec's real time.
 */
export function boardCars(input) {
  const runs = Array.isArray(input) ? input : Array.isArray(input?.runs) ? input.runs : [];
  const byKey = new Map();
  for (const run of runs) {
    if (!run || typeof run !== 'object') continue;
    const car = String(run.car ?? '').trim().replace(/\s+/g, ' ').slice(0, 120);
    const pi = Number(run.pi);
    const timeMs = Number(run.timeMs);
    if (!car || !Number.isInteger(pi) || pi < 100 || pi > 999 || !(timeMs >= 30_000 && timeMs <= 1_800_000)) continue;
    const key = carKey(car);
    const entry = byKey.get(key) ?? { key, car, runs: [], recordedDrivetrain: '' };
    entry.runs.push({ ...run, pi, timeMs });
    const dt = String(run.drivetrain ?? '').trim().toUpperCase();
    if (DT.includes(dt)) entry.recordedDrivetrain = dt;
    byKey.set(key, entry);
  }

  const sheets = [];
  for (const { key, car, runs: list, recordedDrivetrain } of byKey.values()) {
    const best = list.slice().sort((a, b) => a.timeMs - b.timeMs)[0];
    const bestDt = String(best.drivetrain ?? '').trim().toUpperCase();
    let drivetrain = DT.includes(bestDt) ? bestDt : recordedDrivetrain;
    let drivetrainSource = drivetrain ? 'recorded' : '';
    if (!drivetrain) {
      drivetrain = drivetrainFromText(best.status) || drivetrainFromText(best.notes);
      if (drivetrain) drivetrainSource = 'notes';
    }
    if (!drivetrain) {
      drivetrain = first(DRIVETRAIN_GUESS, key, 'RWD');
      drivetrainSource = 'guess';
    }
    const traits = carTraits(car, drivetrain);
    const cls = CLASSES.includes(String(best.class ?? '').toUpperCase()) ? String(best.class).toUpperCase() : classForPi(best.pi);
    sheets.push({
      key,
      car,
      runCount: list.length,
      // The status label (e.g. "JS Insanity") is shown on re-spec cards. Notes never leave this function.
      best: { pi: best.pi, class: cls, timeMs: best.timeMs, status: String(best.status ?? '').trim().replace(/\s+/g, ' ').slice(0, 60) },
      drivetrain,
      drivetrainSource,
      ...traits,
    });
  }
  return sheets.sort((a, b) => a.car.localeCompare(b.car, undefined, { sensitivity: 'base' }));
}

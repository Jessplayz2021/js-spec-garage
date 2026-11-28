// The draft and the build. Pure functions, shared by the server and the browser.
//
// PI in this game is additive and documented (see the README):
//
//   build PI = base PI + Σ upgrade PI
//   upgrade PI = round(176 × (ln(power factor) − ln(weight factor))) + its grip/aero/handling PI
//
// Because power and weight effects are multiplicative, their log-PI adds up exactly, so every
// upgrade has one fixed PI cost for a given car no matter what else you fit.
// 176 = the PI one "e-fold" of power-to-weight is worth (55% of the 320 in expectedPW).

import { createRng } from './rng.mjs';
import { CLASS_BANDS, bandFor, classForPi, expectedPW, clamp } from './classes.mjs';

export const K_PW = 176;
export const DRIVETRAINS = ['RWD', 'AWD', 'FWD'];
const DT_PI = { FWD: -8, RWD: 0, AWD: 12 }; // traction counts in PI
const ASPIRATION_LABEL = { na: 'Naturally aspirated', turbo: 'Turbo', supercharged: 'Supercharged' };

// Stock tyre widths by class (front/rear mm). Widening adds 30 mm to that axle.
const STOCK_WIDTHS = { D: [195, 195], C: [205, 205], B: [215, 225], A: [225, 235], S1: [245, 265], S2: [265, 295], R: [285, 315], X: [305, 335] };

/**
 * Each option: credits, fx = { hp, kg } factors, gripPi (non-power PI), bite / rot handling points,
 * and set = fields it sets on the build (compound, widths, aero, drivetrain).
 * "Stock" is always the first option and is free.
 */
export const CATEGORIES = [
  {
    id: 'engine', label: 'Engine', blurb: 'Cams, intake, exhaust, internals.',
    options: [
      { id: 'stock', label: 'Stock', credits: 0 },
      { id: 'street', label: 'Street', credits: 3000, fx: { hp: 1.08 }, note: '+8% power' },
      { id: 'sport', label: 'Sport', credits: 7500, fx: { hp: 1.16 }, note: '+16% power' },
      { id: 'race', label: 'Race', credits: 15000, fx: { hp: 1.28 }, note: '+28% power' },
    ],
  },
  {
    id: 'aspiration', label: 'Aspiration', blurb: 'Boost. The cheapest PI is rarely the best PI.',
    options: [], // depends on the car - see aspirationOptions()
  },
  {
    id: 'weight', label: 'Weight reduction', blurb: 'Lighter is faster everywhere, especially uphill.',
    options: [
      { id: 'stock', label: 'Stock', credits: 0 },
      { id: 'street', label: 'Street', credits: 2500, fx: { kg: 0.96 }, note: '−4% weight' },
      { id: 'sport', label: 'Sport', credits: 6000, fx: { kg: 0.92 }, note: '−8% weight' },
      { id: 'race', label: 'Race', credits: 12000, fx: { kg: 0.87 }, note: '−13% weight' },
    ],
  },
  {
    id: 'compound', label: 'Tyre compound', blurb: 'Grip is worth more than power on a twisty climb.',
    options: [
      { id: 'stock', label: 'Sport (stock)', credits: 0, set: { compound: 'sport' } },
      { id: 'street', label: 'Street', credits: 0, gripPi: -20, set: { compound: 'street' }, note: 'Downgrade: frees PI' },
      { id: 'semi', label: 'Semi-slick', credits: 4000, gripPi: 22, set: { compound: 'semi' } },
      { id: 'slick', label: 'Slick', credits: 8000, gripPi: 36, set: { compound: 'slick' } },
      { id: 'rally', label: 'Rally', credits: 2500, gripPi: -6, bite: -1, set: { compound: 'rally' }, note: 'Wrong tool, fun though' },
    ],
  },
  {
    id: 'width', label: 'Tyre width', blurb: 'Where the extra rubber goes decides where the grip goes.',
    options: [
      { id: 'stock', label: 'Stock', credits: 0 },
      { id: 'front', label: 'Wider front', credits: 2000, gripPi: 6, bite: 2, rot: 1, set: { widen: 'front' }, note: 'Sharp nose, lively rear' },
      { id: 'rear', label: 'Wider rear', credits: 2000, gripPi: 6, rot: -2, set: { widen: 'rear' }, note: 'Planted rear, lazy nose' },
      { id: 'both', label: 'Wider both', credits: 3500, gripPi: 10, bite: 1, rot: -1, set: { widen: 'both' } },
    ],
  },
  {
    id: 'aero', label: 'Aero', blurb: 'Downforce pays off from S2 up. Below that it mostly adds drag.',
    options: [
      { id: 'stock', label: 'Stock', credits: 0, set: { aero: 'none' } },
      { id: 'splitter', label: 'Front splitter', credits: 2500, gripPi: 6, bite: 1, rot: 1, set: { aero: 'front' } },
      { id: 'wing', label: 'Rear wing', credits: 3000, gripPi: 8, rot: -1, set: { aero: 'rear' } },
      { id: 'full', label: 'Full race aero', credits: 7000, gripPi: 16, bite: 1, rot: -1, set: { aero: 'full' } },
    ],
  },
  {
    id: 'drivetrain', label: 'Drivetrain swap', blurb: 'The big one. Changes how the car leaves every hairpin.',
    options: [], // depends on the car - see drivetrainOptions()
  },
  {
    id: 'transmission', label: 'Transmission', blurb: 'Closer ratios, faster shifts, a proper diff.',
    options: [
      { id: 'stock', label: 'Stock', credits: 0 },
      { id: 'sport', label: 'Sport', credits: 2500, gripPi: 4, note: 'Closer ratios' },
      { id: 'race', label: 'Race + race diff', credits: 6000, gripPi: 9, rot: 1, note: 'Locks the rear: rotates on throttle' },
    ],
  },
  {
    id: 'chassis', label: 'Brakes & suspension', blurb: 'Turn-in, braking, and a front end that bites.',
    options: [
      { id: 'stock', label: 'Stock', credits: 0 },
      { id: 'sport', label: 'Sport', credits: 3000, gripPi: 7, bite: 1 },
      { id: 'race', label: 'Race', credits: 7500, gripPi: 15, bite: 2 },
    ],
  },
];

export const CATEGORY_IDS = CATEGORIES.map((c) => c.id);

function aspirationOptions(car) {
  if (car.aspiration === 'na') {
    return [
      { id: 'stock', label: 'Stock (NA)', credits: 0 },
      { id: 'super', label: 'Supercharger', credits: 9000, fx: { hp: 1.18, kg: 1.015 }, set: { aspiration: 'supercharged' }, note: '+18% power, instant boost' },
      { id: 'turbo', label: 'Single turbo', credits: 11000, fx: { hp: 1.22, kg: 1.02 }, set: { aspiration: 'turbo' }, note: '+22% power' },
      { id: 'twin', label: 'Twin turbo', credits: 16000, fx: { hp: 1.32, kg: 1.03 }, set: { aspiration: 'turbo' }, note: '+32% power, laggy' },
    ];
  }
  const label = car.aspiration === 'supercharged' ? 'pulley' : 'turbo';
  return [
    { id: 'stock', label: `Stock (${ASPIRATION_LABEL[car.aspiration] ?? 'boosted'})`, credits: 0 },
    { id: 'bigger', label: `Bigger ${label}`, credits: 6000, fx: { hp: 1.12, kg: 1.005 }, note: '+12% power' },
    { id: 'race', label: `Race ${label}`, credits: 11000, fx: { hp: 1.2, kg: 1.01 }, note: '+20% power' },
  ];
}

function drivetrainOptions(car) {
  const out = [{ id: 'stock', label: `Stock (${car.drivetrain})`, credits: 0, set: { drivetrain: car.drivetrain } }];
  const swaps = {
    AWD: { credits: 12000, kg: 1.04, note: 'Traction for days, +4% weight' },
    RWD: { credits: 9000, kg: car.drivetrain === 'AWD' ? 0.97 : 1.01, note: 'The JS way' },
    FWD: { credits: 6000, kg: car.drivetrain === 'AWD' ? 0.96 : 0.99, note: 'Why though' },
  };
  for (const dt of DRIVETRAINS) {
    if (dt === car.drivetrain) continue;
    const s = swaps[dt];
    out.push({ id: dt.toLowerCase(), label: `${dt} swap`, credits: s.credits, fx: { kg: s.kg }, gripPi: DT_PI[dt] - DT_PI[car.drivetrain], set: { drivetrain: dt }, note: s.note });
  }
  return out;
}

/** Every category with its options resolved for this car: fixed credits and PI per option. */
export function resolveOptions(car) {
  return CATEGORIES.map((cat) => {
    const raw = cat.id === 'aspiration' ? aspirationOptions(car) : cat.id === 'drivetrain' ? drivetrainOptions(car) : cat.options;
    const options = raw.map((o) => {
      const hp = o.fx?.hp ?? 1;
      const kg = o.fx?.kg ?? 1;
      const pi = Math.round(K_PW * (Math.log(hp) - Math.log(kg))) + (o.gripPi ?? 0);
      return { id: o.id, label: o.label, credits: o.credits, pi, hp, kg, bite: o.bite ?? 0, rot: o.rot ?? 0, set: o.set ?? {}, note: o.note ?? '' };
    });
    return { id: cat.id, label: cat.label, blurb: cat.blurb, options };
  });
}

export const stockChoices = () => Object.fromEntries(CATEGORY_IDS.map((id) => [id, 'stock']));

/** Unknown categories or options fall back to stock, so a bad request can never crash a build. */
export function normaliseChoices(car, choices) {
  const out = stockChoices();
  const cats = resolveOptions(car);
  for (const cat of cats) {
    const want = choices?.[cat.id];
    if (typeof want === 'string' && cat.options.some((o) => o.id === want)) out[cat.id] = want;
  }
  return out;
}

/**
 * The full build for a drafted car (from deal().hand) and a set of choices, checked against
 * the deal's budget and PI cap. Pure and deterministic.
 */
export function computeBuild(car, choices, limits) {
  const picked = normaliseChoices(car, choices);
  const cats = resolveOptions(car);
  let credits = 0;
  let pi = car.basePi;
  let hpF = 1;
  let kgF = 1;
  let bite = 0;
  let rot = 0;
  const state = { compound: 'sport', widen: '', aero: 'none', drivetrain: car.drivetrain, aspiration: car.aspiration };
  const parts = [];
  for (const cat of cats) {
    const opt = cat.options.find((o) => o.id === picked[cat.id]);
    credits += opt.credits;
    pi += opt.pi;
    hpF *= opt.hp;
    kgF *= opt.kg;
    bite += opt.bite;
    rot += opt.rot;
    Object.assign(state, opt.set);
    if (opt.id !== 'stock') parts.push({ category: cat.id, categoryLabel: cat.label, option: opt.id, label: opt.label, credits: opt.credits, pi: opt.pi });
  }
  const hp = Math.round(car.hp * hpF);
  const kg = Math.round(car.kg * kgF);
  const pw = hp / (kg / 1000);

  // Handling points that come from the car itself, not the parts list.
  const layout = [];
  if (car.frontPct >= 56) { rot -= 1; layout.push('Heavy nose: −1 rotation'); }
  if (car.frontPct <= 44) { rot += 1; layout.push('Mid/rear engine: +1 rotation'); }
  if (state.drivetrain === 'RWD') { rot += 2; layout.push('RWD: +2 rotation'); }
  if (state.drivetrain === 'FWD') { rot -= 2; bite -= 1; layout.push('FWD: −2 rotation, −1 bite'); }
  if (state.drivetrain === 'RWD' && pw > 650) { rot += 2; layout.push(`${Math.round(pw)} hp/t through the rear: +2 rotation`); }
  else if (state.drivetrain === 'RWD' && pw > 450) { rot += 1; layout.push(`${Math.round(pw)} hp/t through the rear: +1 rotation`); }
  if (state.drivetrain === 'AWD' && pw > 650) { rot += 1; layout.push(`${Math.round(pw)} hp/t: +1 rotation`); }

  const piClass = classForPi(pi);
  const stock = STOCK_WIDTHS[classForPi(car.basePi)] ?? STOCK_WIDTHS.A;
  const widths = {
    front: stock[0] + (state.widen === 'front' || state.widen === 'both' ? 30 : 0),
    rear: stock[1] + (state.widen === 'rear' || state.widen === 'both' ? 30 : 0),
  };
  const js = isJsSpec({ bite, rot, drivetrain: state.drivetrain });
  const budget = limits?.budget ?? Infinity;
  const cap = limits?.capPi ?? 999;
  const overBudget = Math.max(0, credits - budget);
  const overPi = Math.max(0, pi - cap);
  return {
    choices: picked,
    parts,
    credits,
    budget,
    creditsLeft: budget - credits,
    pi,
    capPi: cap,
    piClass,
    piLeft: cap - pi,
    hp,
    kg,
    pw: Math.round(pw),
    pwRatio: Number((pw / expectedPW(pi)).toFixed(3)),
    frontPct: car.frontPct,
    drivetrain: state.drivetrain,
    aspiration: state.aspiration,
    compound: state.compound,
    aero: state.aero,
    widths,
    bite,
    rotation: rot,
    layout,
    js,
    overBudget,
    overPi,
    ok: overBudget === 0 && overPi === 0 && pi >= 100,
  };
}

/**
 * The JS Spec ("Front grip. Rear problems."):
 *   front bite >= 2      - the nose goes where you point it
 *   rotation 1 to 3      - the rear is a little loose, not a lot
 *   not FWD              - rotation needs the rear wheels involved
 */
export const JS_SPEC = { minBite: 2, minRot: 1, maxRot: 3 };
export function isJsSpec({ bite, rot, drivetrain }) {
  return drivetrain !== 'FWD' && bite >= JS_SPEC.minBite && rot >= JS_SPEC.minRot && rot <= JS_SPEC.maxRot;
}

/** Would switching this one category to this option break the budget or the cap? */
export function checkChoice(car, choices, category, option, limits) {
  const next = { ...normaliseChoices(car, choices), [category]: option };
  const build = computeBuild(car, next, limits);
  if (build.overBudget) return { ok: false, build, reason: `That's ${build.overBudget.toLocaleString('en-GB')} CR over budget.`, limit: 'budget' };
  if (build.overPi) return { ok: false, build, reason: `That's ${build.overPi} PI over the ${build.capPi} cap.`, limit: 'pi' };
  return { ok: true, build };
}

// ---------- the deal ----------

export const HAND_MIN = 3;
export const HAND_MAX = 5;
const WINDOW_BELOW = 60; // a car can join a hand if its board PI is within 60 under the class floor...
const WINDOW_ABOVE = 60; // ...or 60 over the cap

/** Cars from the board whose recorded PI fits a class cap's window. */
export function eligibleCars(cars, band) {
  return cars.filter((c) => c.best.pi >= band.min - WINDOW_BELOW && c.best.pi <= band.max + WINDOW_ABOVE);
}

/**
 * Deal a round: a class cap, a budget, and a hand of 3-5 cars from your board.
 *   cap      a class from your board, weighted by how many runs it has (+2 so rare classes still show)
 *   hand     3-5 eligible cars, shuffled
 *   base PI  cap − deficit (45-130) − 25% of how far the car's board PI sits under the cap
 *   power    expectedPW(base PI) × the car's character, × its weight
 *   budget   18,000-55,000 CR in 500s
 * Same cars + same seed = same deal, always.
 */
export function deal(cars, seed, { mode = 'free', date = null } = {}) {
  const rng = createRng(seed);
  const runsPerClass = new Map();
  for (const c of cars) runsPerClass.set(c.best.class, (runsPerClass.get(c.best.class) ?? 0) + c.runCount);
  const bands = CLASS_BANDS.filter((b) => eligibleCars(cars, b).length >= HAND_MIN && runsPerClass.has(b.cls));
  if (!bands.length) throw Object.assign(new Error('Your Matsumi board needs at least 3 cars in one class to deal a draft.'), { status: 409 });
  const band = rng.weighted(bands, (b) => (runsPerClass.get(b.cls) ?? 0) + 2);
  const pool = rng.shuffle(eligibleCars(cars, band));
  const size = Math.min(pool.length, rng.int(HAND_MIN, HAND_MAX));
  const budget = rng.int(36, 110) * 500;
  const hand = pool.slice(0, size).map((c) => {
    const deficit = rng.int(45, 130);
    const under = Math.max(0, band.max - c.best.pi);
    const basePi = clamp(Math.round(band.max - deficit - under * 0.25), 100, band.max - 30);
    const kg = c.kg;
    const hp = clamp(Math.round(expectedPW(basePi) * c.character * (kg / 1000)), 40, 2400);
    return {
      key: c.key,
      car: c.car,
      basePi,
      baseClass: classForPi(basePi),
      hp,
      kg,
      frontPct: c.frontPct,
      drivetrain: c.drivetrain,
      drivetrainSource: c.drivetrainSource,
      aspiration: c.aspiration,
      year: c.year,
      board: c.best,
      runCount: c.runCount,
    };
  });
  return {
    seed,
    mode,
    date,
    cap: { cls: band.cls, pi: band.max, min: band.min, label: `${band.cls} ${band.max}` },
    budget,
    hand,
  };
}

export const limitsOf = (d) => ({ budget: d.budget, capPi: d.cap.pi });
export const aspirationLabel = (a) => ASPIRATION_LABEL[a] ?? a;
export { bandFor };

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

import { createRng, hashString } from './rng.mjs';
import { CLASS_BANDS, bandFor, classForPi, expectedPW, clamp, tierOf } from './classes.mjs';
import { verifiedOption, verifiedSwaps, SWAP_UNVERIFIED_NOTE } from './verified.mjs';

export const K_PW = 176;
export const DRIVETRAINS = ['RWD', 'AWD', 'FWD'];
// Traction counts in PI. An AWD swap nets +5 on a RWD car once its 4% weight is taken off; the
// J50's real swap is +6, so this stays as it is (docs/calibration.md).
const DT_PI = { FWD: -8, RWD: 0, AWD: 12 };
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
    // No PI: on the J50 the race clutch, transmission, driveline and diff each add 0 PI. They change
    // shift time and unlock tuning, not the stats PI is made of (was +4 sport, +9 race; docs/calibration.md).
    options: [
      { id: 'stock', label: 'Stock', credits: 0 },
      { id: 'sport', label: 'Sport', credits: 2500, note: 'Closer ratios' },
      { id: 'race', label: 'Race + race diff', credits: 6000, rot: 1, note: 'Locks the rear: rotates on throttle' },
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
    // Adding boost to an NA car is an aspiration swap: the game offers them per car (see swapsFor).
    return [
      { id: 'stock', label: 'Stock (NA)', credits: 0 },
      { id: 'super', label: 'Supercharger', credits: 9000, fx: { hp: 1.18, kg: 1.015 }, set: { aspiration: 'supercharged' }, note: '+18% power, instant boost', swap: 'aspiration' },
      { id: 'turbo', label: 'Single turbo', credits: 11000, fx: { hp: 1.22, kg: 1.02 }, set: { aspiration: 'turbo' }, note: '+22% power', swap: 'aspiration' },
      { id: 'twin', label: 'Twin turbo', credits: 16000, fx: { hp: 1.32, kg: 1.03 }, set: { aspiration: 'turbo' }, note: '+32% power, laggy', swap: 'aspiration' },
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
    out.push({ id: dt.toLowerCase(), label: `${dt} swap`, credits: s.credits, fx: { kg: s.kg }, gripPi: DT_PI[dt] - DT_PI[car.drivetrain], set: { drivetrain: dt }, note: s.note, swap: 'drivetrain', swapTo: dt });
  }
  return out;
}

/** Engine swaps exist only where verified data lists them: Garage has no generic engine swap. */
function engineOptions(car) {
  const known = verifiedSwaps(car?.car, 'engine');
  if (!known.known) return CATEGORIES[0].options;
  const extra = known.list.map((s) => ({
    id: s.id,
    label: s.label,
    credits: 0, // the verified price replaces this in resolveOptions
    fx: Number.isFinite(car.hp) && car.hp > 0 && s.hp ? { hp: (car.hp + s.hp) / car.hp } : undefined,
    note: `+${s.hp} hp. Replaces the engine: its own upgrades aren't measured yet.`,
    swap: 'engine',
  }));
  return [...CATEGORIES[0].options, ...extra];
}

/**
 * Per-car swap availability (js-spec-idm#32). With verified swap data for the car, a swap the data
 * lists is offered as real, and when the list is complete nothing else is offered. Without data,
 * Garage's generic swaps stay, marked "estimated: may not exist for this car".
 */
function swapsFor(car, options) {
  const known = { drivetrain: verifiedSwaps(car?.car, 'drivetrain'), aspiration: verifiedSwaps(car?.car, 'aspiration'), engine: verifiedSwaps(car?.car, 'engine') };
  const listed = (o) => {
    const k = known[o.swap];
    return k.known && k.list.some((s) => (o.swap === 'drivetrain' ? s.to === o.swapTo : s.id === o.id));
  };
  return options
    .filter((o) => !o.swap || listed(o) || !(known[o.swap].known && known[o.swap].complete))
    .map((o) => (o.swap && !listed(o) ? { ...o, swapUnverified: true } : o));
}

/**
 * Every category with its options resolved for this car: fixed credits and PI per option.
 * Where verified FH6 data has this car's part (lib/verified.mjs), its real price and PI replace the
 * formula. Each option says where its numbers came from:
 *   priceSrc / piSrc   'stock' | 'verified' | 'summed' (PI added up from parts measured one by one) | 'estimated' (formula)
 *   sourceLabel        who measured it and when, for verified numbers
 *   srcNote            what a summed or scaled number is made of
 *   swapUnverified     a generic swap Garage offers without knowing the game has it for this car
 *   formulaCredits / formulaPi   what Garage's formula alone says (for the calibration record)
 * In a category with a verified option, the other estimated options are scaled by the same
 * real-to-formula ratio for this car, so a Sport part never costs more or adds more PI than the
 * verified Race part. They stay labelled estimated.
 */
export function resolveOptions(car) {
  return CATEGORIES.map((cat) => {
    const raw = cat.id === 'engine' ? engineOptions(car) : cat.id === 'aspiration' ? aspirationOptions(car) : cat.id === 'drivetrain' ? drivetrainOptions(car) : cat.options;
    const options = swapsFor(car, raw).map((o) => {
      const hp = o.fx?.hp ?? 1;
      const kg = o.fx?.kg ?? 1;
      const formulaPi = Math.round(K_PW * (Math.log(hp) - Math.log(kg))) + (o.gripPi ?? 0);
      let pi = formulaPi;
      let credits = o.credits;
      const src = o.id === 'stock' ? { priceSrc: 'stock', piSrc: 'stock' } : { priceSrc: 'estimated', piSrc: 'estimated' };
      const v = o.id === 'stock' ? null : verifiedOption(car?.car, cat.id, o.id);
      if (v) {
        credits = v.credits;
        pi = v.pi;
        Object.assign(src, { priceSrc: v.priceSrc, piSrc: v.piSrc, sourceLabel: v.sourceLabel, srcNote: v.note });
      }
      const out = { id: o.id, label: o.label, credits, pi, hp, kg, bite: o.bite ?? 0, rot: o.rot ?? 0, set: o.set ?? {}, note: o.note ?? '', ...src, formulaCredits: o.credits, formulaPi };
      if (o.swap) out.swapKind = o.swap;
      if (o.swapUnverified) Object.assign(out, { swapUnverified: true, swapNote: SWAP_UNVERIFIED_NOTE });
      return out;
    });
    scaleFromVerified(options);
    return { id: cat.id, label: cat.label, blurb: cat.blurb, options };
  });
}

const roundCr = (n) => Math.max(50, Math.round(n / 50) * 50);

/** Scale a category's estimated options by its verified (non-swap) option's real-to-formula ratio. */
function scaleFromVerified(options) {
  const anchor = options.find((o) => !o.swapKind && o.priceSrc === 'verified' && o.formulaCredits > 0);
  if (!anchor) return;
  for (const o of options) {
    if (o === anchor || o.swapKind || o.id === 'stock' || o.priceSrc !== 'estimated') continue;
    if (o.credits > 0) o.credits = roundCr((o.formulaCredits * anchor.credits) / anchor.formulaCredits);
    if (anchor.formulaPi !== 0) o.pi = Math.round((o.formulaPi * anchor.pi) / anchor.formulaPi);
    o.scaledFrom = anchor.id;
    o.srcNote = `Garage's formula, scaled to match the real ${anchor.label} part on this car.`;
  }
}

export const stockChoices = () => Object.fromEntries(CATEGORY_IDS.map((id) => [id, 'stock']));

/** Where a build starts: the parts on the car now (re-spec) or bone stock (from stock). */
export const startChoices = (car) => ({ ...stockChoices(), ...(car?.fitted ?? {}) });

/** Unknown categories or options fall back to the start, so a bad request can never crash a build. */
export function normaliseChoices(car, choices) {
  const out = startChoices(car);
  const cats = resolveOptions(car);
  for (const cat of cats) {
    const want = choices?.[cat.id];
    if (typeof want === 'string' && cat.options.some((o) => o.id === want)) out[cat.id] = want;
  }
  return out;
}

// ---------- re-spec pricing ----------
//
// A re-spec starts from a real build, so every option is priced from the part that's on the car now:
//   - putting PI on (or swapping for a part with the same PI) costs the new part's full price
//   - taking PI off costs labour: a quarter of the dearer of the two parts, at least 500 CR,
//     rounded up to 250. Nothing is refunded: in the game, parts you take off don't sell back.
// Labour keeps the budget a real limit on a downgrade, not just on an upgrade.

export const LABOUR_RATE = 0.25;
export const LABOUR_MIN = 500;
export const labourFor = (a, b) => Math.max(LABOUR_MIN, Math.ceil((LABOUR_RATE * Math.max(a, b)) / 250) * 250);

/** What switching from the fitted option to `opt` costs, and what kind of change it is. */
export function partCost(fit, opt) {
  if (!fit) return { credits: opt.credits, action: opt.id === 'stock' ? null : 'add' };
  if (opt.id === fit.id) return { credits: 0, action: null };
  if (opt.pi < fit.pi) return { credits: labourFor(fit.credits, opt.credits), action: 'strip' };
  return { credits: opt.credits, action: opt.pi > fit.pi ? 'add' : 'swap' };
}

/**
 * The full build for a drafted car and a set of choices, checked against the deal's limits.
 *   limits = { budget, capPi, floorPi? }   floorPi is the bottom of a re-spec target class
 * A re-spec car (one with `fitted` parts) is priced in deltas from what's fitted.
 * Pure and deterministic.
 */
export function computeBuild(car, choices, limits) {
  const picked = normaliseChoices(car, choices);
  const cats = resolveOptions(car);
  const respec = !!car.fitted;
  let credits = 0;
  let pi = car.basePi;
  let hpF = 1;
  let kgF = 1;
  let bite = 0;
  let rot = 0;
  const state = { compound: 'sport', widen: '', aero: 'none', drivetrain: car.drivetrain, aspiration: car.aspiration };
  const parts = [];
  const fittedParts = [];
  for (const cat of cats) {
    const opt = cat.options.find((o) => o.id === picked[cat.id]);
    const fit = respec ? cat.options.find((o) => o.id === (car.fitted[cat.id] ?? 'stock')) : null;
    const cost = partCost(fit, opt);
    credits += cost.credits;
    pi += opt.pi;
    hpF *= opt.hp;
    kgF *= opt.kg;
    bite += opt.bite;
    rot += opt.rot;
    Object.assign(state, opt.set);
    if (fit && fit.id !== 'stock') fittedParts.push({ category: cat.id, categoryLabel: cat.label, option: fit.id, label: fit.label, pi: fit.pi });
    if (cost.action) {
      const part = { category: cat.id, categoryLabel: cat.label, option: opt.id, label: opt.label, credits: cost.credits, pi: fit ? opt.pi - fit.pi : opt.pi };
      if (fit) Object.assign(part, { action: cost.action, from: fit.label });
      parts.push(part);
    }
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
  const floor = limits?.floorPi ?? 100;
  const overBudget = Math.max(0, credits - budget);
  const overPi = Math.max(0, pi - cap);
  const underPi = Math.max(0, floor - pi);
  const out = {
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
    ok: overBudget === 0 && overPi === 0 && underPi === 0 && pi >= 100,
  };
  if (limits?.floorPi !== undefined) Object.assign(out, { floorPi: floor, underPi });
  if (respec) Object.assign(out, { respec: true, currentPi: car.currentPi, piChange: pi - car.currentPi, fittedParts });
  return out;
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

/**
 * Would switching this one category to this option break a limit? Refused when it busts the
 * budget, or when it adds PI that takes the build over the cap. A re-spec down starts over its
 * target, so taking PI off is always allowed there: only adding more is refused.
 */
export function checkChoice(car, choices, category, option, limits) {
  const now = computeBuild(car, choices, limits);
  const next = { ...normaliseChoices(car, choices), [category]: option };
  const build = computeBuild(car, next, limits);
  if (build.overBudget) return { ok: false, build, reason: `That's ${build.overBudget.toLocaleString('en-GB')} CR over budget.`, limit: 'budget' };
  if (build.overPi && build.pi > now.pi) {
    const reason = now.overPi ? `That adds PI while you're still ${now.overPi} over the ${build.capPi} target.` : `That's ${build.overPi} PI over the ${build.capPi} cap.`;
    return { ok: false, build, reason, limit: 'pi' };
  }
  return { ok: true, build };
}

/** Why a finished build can't be locked in yet, or '' when it can. */
export function lockProblem(build, target = null) {
  if (build.overBudget) return `${build.overBudget.toLocaleString('en-GB')} CR over the budget.`;
  if (build.overPi) return target ? `Still ${build.overPi} PI over the ${target.label} target.` : `${build.overPi} PI over the ${build.capPi} cap.`;
  if (build.underPi) return `${build.underPi} PI short of ${target?.cls ?? 'the target class'} (needs ${build.floorPi}+).`;
  if (build.pi < 100) return 'That build is under 100 PI.';
  return '';
}

// ---------- re-spec: real builds from your board ----------
//
// Every car on the board is already a modified JS Spec build, so a re-spec starts from it as it
// stands: its real class, PI and time. The board doesn't record which parts are fitted, so Garage
// assumes a typical JS Spec parts list for its class (seeded from the car, so it's always the same)
// and works backwards to a "stock-equivalent" PI: board PI − the PI of those parts. The build then
// moves in deltas from there. Power is set so the build carries a typical power-to-weight for its PI.

function fittedFor(sheet, rng) {
  const t = tierOf(sheet.best.pi);
  const pick = (weights) => rng.weighted(Object.entries(weights), ([, w]) => w)[0];
  const na = sheet.aspiration === 'na';
  return {
    engine: pick(t === 0 ? { stock: 2, street: 3, sport: 2, race: 1 } : t === 1 ? { street: 2, sport: 3, race: 2 } : { sport: 2, race: 3 }),
    aspiration: pick(t <= 1 ? (na ? { stock: 3, super: 1, turbo: 1 } : { stock: 2, bigger: 2 }) : (na ? { stock: 2, super: 1, turbo: 2, twin: 1 } : { stock: 1, bigger: 2, race: 2 })),
    weight: pick(t === 0 ? { stock: 1, street: 3, sport: 2 } : t === 1 ? { street: 2, sport: 3, race: 1 } : { sport: 2, race: 3 }),
    compound: t >= 3 ? pick({ slick: 3, semi: 1 }) : t === 2 ? pick({ semi: 3, slick: 1 }) : 'semi',
    width: pick({ front: 3, both: 1 }),
    aero: t === 0 ? pick({ stock: 2, splitter: 2 }) : t === 1 ? pick({ splitter: 3, full: 1 }) : t === 2 ? pick({ splitter: 1, full: 2 }) : 'full',
    drivetrain: 'stock',
    transmission: pick({ sport: 2, race: 1 }),
    chassis: t === 0 ? pick({ sport: 2, race: 1 }) : 'race',
  };
}

function respecCar(sheet, fitted) {
  const cats = resolveOptions(sheet);
  let sum = 0;
  let hpF = 1;
  let kgF = 1;
  for (const cat of cats) {
    const o = cat.options.find((x) => x.id === fitted[cat.id]);
    sum += o.pi;
    hpF *= o.hp;
    kgF *= o.kg;
  }
  const pi = sheet.best.pi;
  const kgNow = Math.round(sheet.kg * kgF);
  const hpNow = clamp(Math.round(expectedPW(pi) * sheet.character * (kgNow / 1000)), 40, 2400);
  const basePi = pi - sum;
  return {
    key: sheet.key,
    car: sheet.car,
    game: 'respec',
    currentPi: pi,
    currentClass: sheet.best.class,
    realMs: sheet.best.timeMs,
    status: sheet.best.status ?? '',
    basePi,
    baseClass: classForPi(basePi),
    hp: Math.max(30, Math.round(hpNow / hpF)),
    kg: sheet.kg,
    frontPct: sheet.frontPct,
    drivetrain: sheet.drivetrain,
    drivetrainSource: sheet.drivetrainSource,
    aspiration: sheet.aspiration,
    year: sheet.year,
    board: sheet.best,
    runCount: sheet.runCount,
    fitted,
  };
}

const fittedPi = (cats, fitted) => cats.reduce((s, c) => s + c.options.find((o) => o.id === fitted[c.id]).pi, 0);

/** One board car as a re-spec build: its assumed parts, stock-equivalent PI and power. Deterministic. */
export function respecSheet(sheet) {
  const rng = createRng(hashString(`fitted:${sheet.key}:${sheet.best.pi}`));
  const fitted = fittedFor(sheet, rng);
  const cats = resolveOptions(sheet);
  // Keep the stock-equivalent PI plausible (100+): take the biggest part back to stock until it is.
  for (let guard = 0; guard < 12 && sheet.best.pi - fittedPi(cats, fitted) < 100; guard++) {
    const biggest = cats
      .map((c) => ({ id: c.id, pi: c.options.find((o) => o.id === fitted[c.id]).pi }))
      .sort((a, b) => b.pi - a.pi)[0];
    if (biggest.pi <= 0) break;
    fitted[biggest.id] = 'stock';
  }
  // The board is all JS Spec builds: try the tyre width / gearbox / chassis until it reads as one.
  let car = respecCar(sheet, fitted);
  if (!computeBuild(car, fitted).js) {
    outer: for (const width of [fitted.width, 'front', 'both']) {
      for (const transmission of [fitted.transmission, 'sport', 'race', 'stock']) {
        for (const chassis of [fitted.chassis, 'race', 'sport']) {
          const f = { ...fitted, width, transmission, chassis };
          const c = respecCar(sheet, f);
          if (c.basePi >= 100 && computeBuild(c, f).js) { car = c; break outer; }
        }
      }
    }
  }
  return car;
}

/** The cheapest build in [floor, cap] itself: { credits, pi, choices }, or null if there isn't one. */
export function cheapestBuild(car, floor, cap) {
  const cats = resolveOptions(car);
  let dp = new Map([[car.basePi, { c: 0, picks: [] }]]);
  for (const cat of cats) {
    const fit = car.fitted ? cat.options.find((o) => o.id === (car.fitted[cat.id] ?? 'stock')) : null;
    const next = new Map();
    for (const [p, st] of dp) {
      for (const o of cat.options) {
        const nc = st.c + partCost(fit, o).credits;
        const prev = next.get(p + o.pi);
        if (!prev || prev.c > nc) next.set(p + o.pi, { c: nc, picks: [...st.picks, o.id] });
      }
    }
    dp = next;
  }
  let best = null;
  for (const [p, st] of dp) {
    if (p >= floor && p <= cap && (!best || st.c < best.credits)) best = { credits: st.c, pi: p, choices: Object.fromEntries(cats.map((c, i) => [c.id, st.picks[i]])) };
  }
  return best;
}

/**
 * Cheapest way (credits) to get a car's PI into [floor, cap], over every combination of options.
 * A small dynamic programme over PI totals: 9 categories × ≤5 options. Infinity if impossible.
 */
export function cheapestInWindow(car, floor, cap) {
  const cats = resolveOptions(car);
  let dp = new Map([[car.basePi, 0]]);
  for (const cat of cats) {
    const fit = car.fitted ? cat.options.find((o) => o.id === (car.fitted[cat.id] ?? 'stock')) : null;
    const next = new Map();
    for (const [p, c] of dp) {
      for (const o of cat.options) {
        const np = p + o.pi;
        const nc = c + partCost(fit, o).credits;
        if (!next.has(np) || next.get(np) > nc) next.set(np, nc);
      }
    }
    dp = next;
  }
  let best = Infinity;
  for (const [p, c] of dp) if (p >= floor && p <= cap && c < best) best = c;
  return best;
}

export const RESPEC_DOWN = { min: 15, max: 130 }; // a target cap 15-130 PI under the build...
export const RESPEC_UP = { min: 20, max: 120 }; //   ...or 20-120 PI over it
const MIN_WINDOW = 10; // an upward target leaves at least 10 PI between the class floor and the cap
export const RESPEC_BUDGET = { min: 3000, max: 60_000 }; // a re-spec budget is always in this range

/**
 * Every sensible re-spec target for a build: always a different class (never X: that's one exact
 * PI), with its cap 15-130 PI below the build or 20-120 above it, and reachable with the catalogue
 * within the biggest re-spec budget (a low-D build pushed up to C can need 80,000+ CR).
 * Caps are the class maximum or a round number: in the upper half of the class going down, or
 * anywhere that leaves a 10-PI window going up.
 */
export function respecTargets(car) {
  const p = car.currentPi;
  const cur = classForPi(p);
  const out = [];
  for (const band of CLASS_BANDS) {
    if (band.cls === cur || band.cls === 'X') continue;
    const caps = [band.max];
    for (let c = Math.floor((band.max - 1) / 5) * 5; c >= band.min; c -= 5) caps.push(c);
    for (const c of caps) {
      if (band.max < p) {
        if (c < band.min + (band.max - band.min) / 2) continue;
        if (p - c < RESPEC_DOWN.min || p - c > RESPEC_DOWN.max) continue;
        out.push({ dir: 'down', cls: band.cls, min: band.min, pi: c, label: `${band.cls} ${c}` });
      } else if (band.min > p) {
        if (c < band.min + MIN_WINDOW) continue;
        if (c - p < RESPEC_UP.min || c - p > RESPEC_UP.max) continue;
        out.push({ dir: 'up', cls: band.cls, min: band.min, pi: c, label: `${band.cls} ${c}` });
      }
    }
  }
  return out.filter((t) => cheapestInWindow(car, t.min, t.pi) <= RESPEC_BUDGET.max);
}

/** Pick one target (down or up, about evenly) and a budget that makes it doable but not free. */
export function pickTarget(car, rng) {
  const all = respecTargets(car);
  if (!all.length) return null;
  const down = all.filter((t) => t.dir === 'down');
  const up = all.filter((t) => t.dir === 'up');
  const side = down.length && up.length ? (rng.next() < 0.5 ? down : up) : down.length ? down : up;
  const classMax = side.filter((t) => t.pi === bandFor(t.cls).max);
  const target = classMax.length && rng.next() < 0.45 ? rng.pick(classMax) : rng.pick(side);
  const cheapest = cheapestInWindow(car, target.min, target.pi);
  const budget = clamp(Math.ceil(Math.max(cheapest + 2500, cheapest * rng.range(1.3, 1.9)) / 500) * 500, RESPEC_BUDGET.min, RESPEC_BUDGET.max);
  return { target, budget, cheapest };
}

/** "Take your S2 876 BMW M4 CS down to A 700" / "Push the 2017 Giulia (S2 822) up to R 930". */
export function respecBrief(card) {
  const t = card.target;
  return t.dir === 'down'
    ? `Take your ${card.currentClass} ${card.currentPi} ${card.car} down to ${t.label}`
    : `Push the ${card.car} (${card.currentClass} ${card.currentPi}) up to ${t.label}`;
}

/**
 * Deal a re-spec round: 3-5 real builds from your board, each with its own new class target and
 * budget. Same board + same seed = same deal.
 */
export function dealRespec(cars, seed, { mode = 'free', date = null } = {}) {
  const rng = createRng(seed);
  const sorted = cars.slice().sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const pool = rng.shuffle(sorted);
  const size = rng.int(HAND_MIN, HAND_MAX);
  const hand = [];
  for (const sheet of pool) {
    if (hand.length >= size) break;
    const card = respecSheet(sheet);
    const picked = pickTarget(card, rng);
    if (!picked) continue;
    const full = { ...card, target: picked.target, budget: picked.budget };
    full.brief = respecBrief(full);
    hand.push(full);
  }
  if (hand.length < HAND_MIN) throw Object.assign(new Error('Your Matsumi board needs at least 3 builds to deal a re-spec.'), { status: 409 });
  return { seed, mode, date, game: 'respec', cap: null, budget: null, hand };
}

// ---------- from stock ----------

export const HAND_MIN = 3;
export const HAND_MAX = 5;
const WINDOW_BELOW = 60; // a board car you'll fill in joins if its board PI is within 60 under the class floor...
const WINDOW_ABOVE = 60; // ...or 60 over the cap
export const STOCK_ROOM = { min: 25, max: 160 }; // a stock car joins when its stock PI is 25-160 under the cap

/**
 * Which pool entries can join a hand under this class cap.
 *   eligibleBy 'stock'   its stock PI is 25-160 under the cap
 *   eligibleBy 'board'   a board car you'll fill in: its board PI is near the class. Decided by the
 *                        board PI even once its stock specs are known, so typing them in mid-deal
 *                        never reshuffles the hand.
 */
export function eligibleCars(pool, band) {
  return pool.filter((c) => (c.eligibleBy === 'board'
    ? Number.isFinite(c.board?.pi) && c.board.pi >= band.min - WINDOW_BELOW && c.board.pi <= band.max + WINDOW_ABOVE
    : Number.isFinite(c.stockPi) && c.stockPi >= band.max - STOCK_ROOM.max && c.stockPi <= band.max - STOCK_ROOM.min));
}

/** A pool entry (see lib/stockpool.mjs) as a card in the hand. */
function stockCard(c) {
  const known = Number.isFinite(c.stockPi);
  const kg = c.kg ?? c.traits.kg;
  const hp = known ? (c.hp ?? clamp(Math.round(expectedPW(c.stockPi) * c.traits.character * (kg / 1000)), 40, 2400)) : null;
  return {
    key: c.key,
    car: c.car,
    game: 'stock',
    basePi: known ? c.stockPi : null,
    baseClass: known ? classForPi(c.stockPi) : '',
    needsSpecs: !known,
    source: c.source,
    hp,
    kg,
    powerGiven: c.hp != null,
    weightGiven: c.kg != null,
    frontPct: c.traits.frontPct,
    drivetrain: c.drivetrain,
    drivetrainSource: c.drivetrainSource,
    aspiration: c.traits.aspiration,
    year: c.year ?? c.traits.year,
    type: c.type ?? '',
    country: c.country ?? '',
    board: c.board ?? null,
    runCount: c.runCount ?? 0,
  };
}

/**
 * Deal a From-stock round: a class cap, a budget, and a hand of 3-5 stock cars.
 *   pool     stock cars from lib/stockpool.mjs (the FH6 list, your stock specs, maybe board cars)
 *   cap      a class your board has runs in, weighted by how many (+2 so rare classes still show)
 *   hand     3-5 eligible cars, shuffled
 *   budget   18,000-55,000 CR in 500s
 * Same pool + same seed = same deal, always (the pool is sorted first).
 */
export function deal(pool, seed, { mode = 'free', date = null, classWeights = null } = {}) {
  const rng = createRng(seed);
  const sorted = pool.slice().sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const weightOf = (cls) => classWeights?.get(cls) ?? 0;
  const bands = CLASS_BANDS.filter((b) => eligibleCars(sorted, b).length >= HAND_MIN && (!classWeights || classWeights.has(b.cls)));
  if (!bands.length) {
    const msg = sorted.length
      ? 'Not enough stock cars fit a class your board races in. Loosen the filters, add stock specs, or get the FH6 car list.'
      : 'No cars with stock specs yet. Get the FH6 car list, enter some stock specs, or deal your board cars and fill them in as you go.';
    throw Object.assign(new Error(msg), { status: 409, code: 'no-stock-cars' });
  }
  const band = rng.weighted(bands, (b) => weightOf(b.cls) + 2);
  const eligible = rng.shuffle(eligibleCars(sorted, band));
  const size = Math.min(eligible.length, rng.int(HAND_MIN, HAND_MAX));
  const budget = rng.int(36, 110) * 500;
  const hand = eligible.slice(0, size).map(stockCard);
  return {
    seed,
    mode,
    date,
    game: 'stock',
    cap: { cls: band.cls, pi: band.max, min: band.min, label: `${band.cls} ${band.max}` },
    budget,
    hand,
  };
}

/** The limits a card is built against: its own target and budget (re-spec) or the deal's (from stock). */
export function limitsFor(d, car) {
  if (car?.target) return { budget: car.budget, capPi: car.target.pi, floorPi: car.target.min };
  return { budget: d.budget, capPi: d.cap.pi };
}
export const limitsOf = (d) => ({ budget: d.budget, capPi: d.cap.pi });
export const aspirationLabel = (a) => ASPIRATION_LABEL[a] ?? a;
export { bandFor };

// Verified FH6 data: real prices and PI changes read off the game by hand, per car and part
// (js-spec-idm#32). Shared by the server and the browser. Pure data plus small lookups; nothing
// here is fetched, scraped or copied from anywhere.
//
// Where Garage has a verified number for a car, it uses it instead of its formula, and the build
// screen says "verified". Everything else stays Garage's estimate and says "estimated".
//
// The shape:
//
//   SOURCES[id] = { label, kind, by, how, date, ref, url?, licence, licenceCleared }
//     kind 'own'          numbers Jess read off the game themselves. Always usable.
//     kind 'third-party'  numbers from somewhere else (for example a wiki). Ignored, row by row,
//                         until `licenceCleared` is true. That is Jess's call, after a licence
//                         check: see docs/calibration.md, "Other sources".
//
//   VERIFIED_CARS[car key] = {
//     car, aliases: [other spellings of the name],
//     stock: { cls, pi, drivetrain, aspiration, source },
//     swaps: { complete, source, list: [ { kind: 'engine' | 'drivetrain', ... part: <part key> } ] }
//       complete: true  the list is every swap the game offers this car, so nothing else is offered
//     parts: { <part key>: { part, level, priceCr, effect, piAfter, piChange, source, note? } }
//       every row is that one part fitted to the stock car, as the upgrade shop shows it
//     options: { '<category>.<option>': [part keys] }
//       which measured parts make up each of Garage's options. One part: price and PI are both
//       verified. Several parts: the price is verified (prices add up exactly); the PI is the sum of
//       parts measured one at a time ('summed'), which the build screen still labels estimated.
//   }
//
// Part keys are "<part>|<level>", lower case, single spaces (see partKey).

export const SOURCES = Object.freeze({
  'jess-ingame-2026-12-02': Object.freeze({
    label: 'Jess, in-game, 2 Dec 2026',
    kind: 'own',
    by: 'Jess',
    how: 'in-game upgrade shop, one part at a time on the stock car',
    date: '2026-12-02',
    ref: 'js-spec-idm#32',
    licence: 'own measurement',
    licenceCleared: true,
  }),
});

const J = 'jess-ingame-2026-12-02';

export const partKey = (part, level = '') => `${String(part ?? '').trim().toLowerCase().replace(/\s+/g, ' ')}|${String(level ?? '').trim().toLowerCase().replace(/\s+/g, ' ')}`;
export const carKey = (name) => String(name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

const row = (part, level, priceCr, effect, piAfter, piChange, note) => ({ part, level, priceCr, effect, piAfter, piChange, source: J, ...(note ? { note } : {}) });

function deepFreeze(o) {
  if (o && typeof o === 'object') {
    for (const v of Object.values(o)) deepFreeze(v);
    Object.freeze(o);
  }
  return o;
}

// The 2017 Ferrari J50: stock S1 772, RWD, twin-turbo V8. Jess's screenshots, 2 Dec 2026, posted on
// js-spec-idm#32. Exactly as given there; Jess doesn't fit the camshaft, so it isn't recorded.
const J50_PARTS = [
  row('Intake', 'Race', 1800, '+18 hp', 775, 3),
  row('Fuel System', 'Race', 2200, '+27 hp', 776, 4),
  row('Ignition', 'Race', 1950, '+22 hp', 775, 3),
  row('Exhaust', 'Race', 2050, '+31 hp', 778, 6),
  row('Valves', 'Race', 4800, '+21 hp', 775, 3),
  row('Twin Turbo', 'Race', 5400, '+74 hp', 782, 10),
  row('Intercooler', 'Race', 2200, '+12 hp', 773, 1),
  row('Flywheel', 'Race', 2400, '−2 kg', 772, 0),
  row('Weight Reduction', 'Race', 2350, '−241 kg', 796, 24),
  row('Front Anti-roll Bars', 'Race', 1900, 'unlocks tuning', 772, 0),
  row('Springs & Dampers', 'Race', 2050, 'ride height −1.7 cm, unlocks tuning', 772, 0),
  row('Clutch', 'Race', 2250, 'shift time +0.00 s', 772, 0),
  row('Transmission', 'Race', 2400, 'shift time −0.04 s, unlocks gearing', 772, 0),
  row('Driveline', 'Race', 2100, '−2.4 kg', 772, 0),
  row('Diff', 'Race', 2250, 'unlocks diff tuning', 772, 0),
  row('Tyre Compound', 'Semi-Slick', 10000, 'grip +0.07', 788, 16),
  row('Front Tyre Width', '275 mm', 2800, 'wider front (275/30R20)', 776, 4),
  row('Rear Tyre Width', '335 mm', 4000, 'wider rear (335/25R20)', 777, 5),
  row('Front Track Width', 'Upgraded', 300, '', 772, 0),
  row('Rear Track Width', 'Upgraded', 300, '', 772, 0),
  row('Engine Swap', '6.3L V12 Hybrid', 77500, '+355 hp', 808, 36, 'Moves the car from S1 to S2.'),
  row('Drivetrain Swap', 'AWD', 10000, 'speed 8.5→6.0, acceleration 6.8→9.3, handling 6.7→6.3', 778, 6, 'From RWD.'),
];

export const VERIFIED_CARS = deepFreeze({
  '2017 ferrari j50': {
    car: '2017 Ferrari J50',
    aliases: ['ferrari j50', 'ferrari j50 2017'],
    stock: { cls: 'S1', pi: 772, drivetrain: 'RWD', aspiration: 'turbo', source: J },
    swaps: {
      complete: true,
      source: J,
      list: [
        { kind: 'engine', id: 'swap-v12-hybrid', label: '6.3L V12 Hybrid swap', hp: 355, part: partKey('Engine Swap', '6.3L V12 Hybrid') },
        { kind: 'drivetrain', to: 'AWD', part: partKey('Drivetrain Swap', 'AWD') },
      ],
    },
    parts: Object.fromEntries(J50_PARTS.map((r) => [partKey(r.part, r.level), r])),
    options: {
      'engine.race': ['Intake', 'Fuel System', 'Ignition', 'Exhaust', 'Valves', 'Intercooler', 'Flywheel'].map((p) => partKey(p, 'Race')),
      'engine.swap-v12-hybrid': [partKey('Engine Swap', '6.3L V12 Hybrid')],
      'aspiration.race': [partKey('Twin Turbo', 'Race')],
      'weight.race': [partKey('Weight Reduction', 'Race')],
      'compound.semi': [partKey('Tyre Compound', 'Semi-Slick')],
      'width.front': [partKey('Front Tyre Width', '275 mm')],
      'width.rear': [partKey('Rear Tyre Width', '335 mm')],
      'width.both': [partKey('Front Tyre Width', '275 mm'), partKey('Rear Tyre Width', '335 mm')],
      'drivetrain.awd': [partKey('Drivetrain Swap', 'AWD')],
      'transmission.race': ['Clutch', 'Transmission', 'Driveline', 'Diff'].map((p) => partKey(p, 'Race')),
    },
    optionNotes: {
      'engine.race': 'Without the camshaft (Jess doesn\'t fit it).',
    },
  },
});

const ALIASES = new Map(Object.entries(VERIFIED_CARS).flatMap(([k, v]) => [[k, k], ...(v.aliases ?? []).map((a) => [carKey(a), k])]));

/** A source counts only when it's our own measurement, or a third-party source Jess has cleared. */
export function usableSource(id, sources = SOURCES) {
  const s = Object.hasOwn(sources, id) ? sources[id] : null;
  if (!s) return false;
  return s.kind === 'own' || s.licenceCleared === true;
}

/** The verified record for a car name (any alias, any case/spacing), or null. */
export function verifiedCar(name) {
  const k = ALIASES.get(carKey(name));
  return k ? VERIFIED_CARS[k] : null;
}

/** One measured part for a car, with its source label, or null (unknown, or its source isn't usable yet). */
export function verifiedPart(name, part, level = '') {
  const v = verifiedCar(name);
  const r = v?.parts[partKey(part, level)];
  if (!r || !usableSource(r.source)) return null;
  return { ...r, sourceLabel: SOURCES[r.source].label };
}

/**
 * Garage's option `<category>.<option>` on this car, from verified parts, or null when there's no
 * usable data for it:
 *   { credits, pi, priceSrc: 'verified', piSrc: 'verified' | 'summed', parts, sourceLabel, note }
 * One part: both verified. Several: price verified (it adds up exactly), PI summed from parts
 * measured one at a time ('summed', shown as estimated), with a note saying so.
 */
export function verifiedOption(name, category, option) {
  const v = verifiedCar(name);
  const keys = v?.options[`${category}.${option}`];
  if (!keys?.length) return null;
  const rows = keys.map((k) => v.parts[k]);
  if (rows.some((r) => !r || !usableSource(r.source) || !Number.isFinite(r.priceCr) || !Number.isInteger(r.piChange))) return null;
  const credits = rows.reduce((s, r) => s + r.priceCr, 0);
  const pi = rows.reduce((s, r) => s + r.piChange, 0);
  const labels = [...new Set(rows.map((r) => SOURCES[r.source].label))];
  const single = rows.length === 1;
  const notes = [];
  if (!single) notes.push(`Sum of ${rows.length} parts each measured on its own; the PI fitted together isn't measured yet.`);
  if (v.optionNotes?.[`${category}.${option}`]) notes.push(v.optionNotes[`${category}.${option}`]);
  return {
    credits,
    pi,
    priceSrc: 'verified',
    piSrc: single ? 'verified' : 'summed',
    parts: rows.map((r) => `${r.part}${r.level ? ` (${r.level})` : ''}`),
    sourceLabel: labels.join('; '),
    note: notes.join(' '),
  };
}

/**
 * Which swaps of this kind the game offers the car, from verified data:
 *   { known: true, complete, list }  the car has verified swap data (complete = nothing else exists)
 *   { known: false }                 no data: generic swaps are offered, labelled as estimates
 */
export function verifiedSwaps(name, kind) {
  const v = verifiedCar(name);
  if (!v?.swaps || !usableSource(v.swaps.source)) return { known: false };
  return { known: true, complete: !!v.swaps.complete, list: v.swaps.list.filter((s) => s.kind === kind) };
}

/** The car's stock facts from verified data (aspiration, drivetrain, stock PI), or null. */
export function verifiedStock(name) {
  const v = verifiedCar(name);
  return v?.stock && usableSource(v.stock.source) ? { ...v.stock, sourceLabel: SOURCES[v.stock.source].label } : null;
}

export const SWAP_UNVERIFIED_NOTE = 'Estimated: may not exist for this car';

/** One line for the build screen: does Garage have real data for this car, and from whom. */
export function carDataLine(name) {
  const v = verifiedCar(name);
  if (!v) return '≈ No verified FH6 data for this car yet: every price and PI here is Garage\'s estimate, and its swaps may not exist in the game.';
  const labels = [...new Set(Object.values(v.parts).filter((r) => usableSource(r.source)).map((r) => SOURCES[r.source].label))];
  if (!labels.length) return '≈ No usable FH6 data for this car yet: every price and PI here is Garage\'s estimate.';
  return `✓ Verified FH6 data for this car (${labels.join('; ')}). Parts marked ✓ verified use it; the rest are ≈ estimated.`;
}

/**
 * What the build screen says about one option's numbers. Plain text with a symbol, never colour
 * alone. `fit` is the part on the car now (re-spec) or null; `action` is partCost's action.
 *   { pi: { kind, text }, price: { kind, text }, line, title }
 */
export function provenanceOf(opt, fit = null, action = null) {
  const kindOf = (a, b) => (a === 'verified' && (b === undefined || b === 'verified' || b === 'stock') ? 'verified' : 'estimated');
  const piKind = fit && fit.id !== opt.id ? kindOf(opt.piSrc, fit.piSrc) : kindOf(opt.piSrc);
  // Labour on a strip is Garage's own rule (a quarter of the dearer part), not a game price.
  const priceKind = action === 'strip' ? 'estimated' : kindOf(opt.priceSrc);
  const word = (k) => (k === 'verified' ? '✓ verified' : '≈ estimated');
  const pi = { kind: piKind, text: `PI ${word(piKind)}` };
  const price = { kind: priceKind, text: `${action === 'strip' ? 'Labour' : 'Price'} ${word(priceKind)}` };
  const line = piKind === priceKind ? `${piKind === 'verified' ? '✓ Verified' : '≈ Estimated'}: PI and ${action === 'strip' ? 'labour' : 'price'}` : `${pi.text} · ${price.text}`;
  const bits = [];
  if (opt.sourceLabel) bits.push(`Real data: ${opt.sourceLabel}.`);
  if (opt.srcNote) bits.push(opt.srcNote);
  const formula = [opt.piSrc, opt.priceSrc, fit && fit.id !== opt.id ? fit.piSrc : null].includes('estimated');
  if (action === 'strip') bits.push('Labour is Garage\'s own rule, not a game price.');
  if (formula) bits.push('Estimated numbers come from Garage\'s formula.');
  return { pi, price, line, title: bits.join(' ') };
}

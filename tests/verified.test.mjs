// Verified FH6 data (js-spec-idm#32): the J50's real numbers, per-car swaps, the verified/estimated
// labels, and docs/calibration.md matching the code.
import './fixtures/no-real-apps.mjs'; // never a real app or the internet
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveOptions, computeBuild, CATEGORIES } from '../lib/garage.mjs';
import { carTraits } from '../lib/cars.mjs';
import {
  SOURCES, VERIFIED_CARS, verifiedCar, verifiedPart, verifiedOption, verifiedSwaps, verifiedStock, usableSource, provenanceOf, carDataLine, partKey, SWAP_UNVERIFIED_NOTE,
} from '../lib/verified.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const J50_NAME = '2017 Ferrari J50';
const traits = carTraits(J50_NAME, 'RWD');
const J50 = { key: '2017 ferrari j50', car: J50_NAME, basePi: 772, hp: 680, kg: traits.kg, frontPct: traits.frontPct, drivetrain: 'RWD', aspiration: traits.aspiration, year: 2017 };
const UNKNOWN = { key: 'test car', car: 'Test Car', basePi: 700, hp: 300, kg: 1500, frontPct: 53, drivetrain: 'RWD', aspiration: 'na', year: 2010 };
const optionsOf = (car) => Object.fromEntries(resolveOptions(car).map((c) => [c.id, Object.fromEntries(c.options.map((o) => [o.id, o]))]));

// The rows exactly as Jess posted them on js-spec-idm#32 (part, level, price, PI with just that part).
const ISSUE_ROWS = [
  ['Intake', 'Race', 1800, 775], ['Fuel System', 'Race', 2200, 776], ['Ignition', 'Race', 1950, 775],
  ['Exhaust', 'Race', 2050, 778], ['Valves', 'Race', 4800, 775], ['Twin Turbo', 'Race', 5400, 782],
  ['Intercooler', 'Race', 2200, 773], ['Flywheel', 'Race', 2400, 772], ['Weight Reduction', 'Race', 2350, 796],
  ['Front Anti-roll Bars', 'Race', 1900, 772], ['Springs & Dampers', 'Race', 2050, 772], ['Clutch', 'Race', 2250, 772],
  ['Transmission', 'Race', 2400, 772], ['Driveline', 'Race', 2100, 772], ['Diff', 'Race', 2250, 772],
  ['Tyre Compound', 'Semi-Slick', 10000, 788], ['Front Tyre Width', '275 mm', 2800, 776], ['Rear Tyre Width', '335 mm', 4000, 777],
  ['Front Track Width', 'Upgraded', 300, 772], ['Rear Track Width', 'Upgraded', 300, 772],
  ['Engine Swap', '6.3L V12 Hybrid', 77500, 808], ['Drivetrain Swap', 'AWD', 10000, 778],
];

test('verified data: every J50 row from the issue, exactly, with its source', () => {
  const v = verifiedCar(J50_NAME);
  assert.ok(v);
  assert.equal(Object.keys(v.parts).length, ISSUE_ROWS.length, 'no extra or missing rows');
  for (const [part, level, price, piAfter] of ISSUE_ROWS) {
    const r = verifiedPart(J50_NAME, part, level);
    assert.ok(r, `${part} ${level}`);
    assert.equal(r.priceCr, price, `${part} price`);
    assert.equal(r.piAfter, piAfter, `${part} PI`);
    assert.equal(r.piChange, piAfter - 772, `${part} PI change`);
    assert.equal(r.sourceLabel, 'Jess, in-game, 2 Dec 2026');
  }
  assert.equal(verifiedPart(J50_NAME, 'Camshaft', 'Race'), null, 'Jess doesn\'t fit the camshaft, so it isn\'t recorded');
  assert.deepEqual(verifiedStock(J50_NAME), { cls: 'S1', pi: 772, drivetrain: 'RWD', aspiration: 'turbo', source: 'jess-ingame-2026-12-02', sourceLabel: 'Jess, in-game, 2 Dec 2026' });
  // Every value's source is a known, usable one, and the data can't be changed at runtime.
  for (const car of Object.values(VERIFIED_CARS)) for (const r of Object.values(car.parts)) assert.ok(usableSource(r.source), r.part);
  assert.ok(Object.isFrozen(VERIFIED_CARS) && Object.isFrozen(VERIFIED_CARS['2017 ferrari j50'].parts) && Object.isFrozen(SOURCES));
});

test('verified data: the name matches in any case, spacing or alias, and nothing else', () => {
  for (const n of ['2017 Ferrari J50', '  2017 ferrari   J50 ', 'Ferrari J50', 'ferrari j50 2017']) assert.equal(verifiedCar(n)?.car, J50_NAME, n);
  for (const n of ['Ferrari J5', '2017 Ferrari J50 Spider', '', null, undefined, '__proto__', 'constructor']) assert.equal(verifiedCar(n), null, String(n));
  assert.equal(verifiedPart(J50_NAME, 'constructor', ''), null);
  assert.equal(verifiedPart('Test Car', 'Intake', 'Race'), null);
});

test('the J50 build uses the verified prices and PI, marked verified', () => {
  const o = optionsOf(J50);
  const exact = { 'aspiration.race': [5400, 10], 'weight.race': [2350, 24], 'compound.semi': [10000, 16], 'width.front': [2800, 4], 'width.rear': [4000, 5], 'drivetrain.awd': [10000, 6], 'engine.swap-v12-hybrid': [77500, 36] };
  for (const [id, [credits, pi]] of Object.entries(exact)) {
    const [cat, opt] = id.split('.');
    const x = o[cat][opt];
    assert.ok(x, id);
    assert.equal(x.credits, credits, `${id} credits`);
    assert.equal(x.pi, pi, `${id} PI`);
    assert.equal(x.priceSrc, 'verified', id);
    assert.equal(x.piSrc, 'verified', id);
    assert.equal(x.sourceLabel, 'Jess, in-game, 2 Dec 2026', id);
  }
  // Several parts: the price adds up exactly (verified), the PI is a sum of single readings.
  const summed = { 'engine.race': [17400, 20, 7], 'width.both': [6800, 9, 2], 'transmission.race': [9000, 0, 4] };
  for (const [id, [credits, pi, n]] of Object.entries(summed)) {
    const [cat, opt] = id.split('.');
    const x = o[cat][opt];
    assert.deepEqual([x.credits, x.pi, x.priceSrc, x.piSrc], [credits, pi, 'verified', 'summed'], id);
    assert.match(x.srcNote, new RegExp(`Sum of ${n} parts`), id);
  }
  // A whole build adds up from those numbers.
  const b = computeBuild(J50, { weight: 'race', compound: 'semi', drivetrain: 'awd' });
  assert.equal(b.pi, 772 + 24 + 16 + 6);
  assert.equal(b.credits, 2350 + 10000 + 10000);
  assert.equal(b.drivetrain, 'AWD');
});

test('the J50: other options in a verified category are scaled estimates, never better value than the real part', () => {
  const o = optionsOf(J50);
  for (const [cat, top] of [['engine', 'race'], ['weight', 'race'], ['aspiration', 'race']]) {
    for (const x of Object.values(o[cat])) {
      if (x.id === 'stock' || x.id === top || x.swapKind) continue;
      assert.equal(x.piSrc, 'estimated', `${cat}.${x.id}`);
      assert.equal(x.scaledFrom, top);
      assert.ok(x.pi <= o[cat][top].pi && x.credits <= o[cat][top].credits, `${cat}.${x.id} is no better than ${top}`);
    }
  }
  // Categories with no verified option keep Garage's formula untouched.
  assert.deepEqual([o.aero.full.credits, o.aero.full.pi, o.aero.full.scaledFrom], [7000, 16, undefined]);
  assert.deepEqual([o.chassis.race.credits, o.chassis.race.pi, o.chassis.race.piSrc], [7500, 15, 'estimated']);
});

test('an unknown car comes back as Garage\'s estimate, all of it', () => {
  const cats = resolveOptions(UNKNOWN);
  assert.equal(cats.length, CATEGORIES.length);
  for (const c of cats) {
    for (const x of c.options) {
      if (x.id === 'stock') { assert.deepEqual([x.priceSrc, x.piSrc], ['stock', 'stock']); continue; }
      assert.equal(x.priceSrc, 'estimated', `${c.id}.${x.id}`);
      assert.equal(x.piSrc, 'estimated', `${c.id}.${x.id}`);
      assert.equal(x.sourceLabel, undefined);
      assert.equal(x.scaledFrom, undefined);
      assert.equal(x.credits, x.formulaCredits);
      assert.equal(x.pi, x.formulaPi);
    }
  }
  assert.equal(verifiedOption('Test Car', 'weight', 'race'), null);
  assert.match(carDataLine('Test Car'), /^≈ No verified FH6 data for this car yet/);
  assert.match(carDataLine(J50_NAME), /^✓ Verified FH6 data for this car \(Jess, in-game, 2 Dec 2026\)/);
});

test('swaps: the J50 gets exactly the swaps the game has; other cars get generic ones, labelled', () => {
  const j = Object.fromEntries(resolveOptions(J50).map((c) => [c.id, c.options]));
  assert.deepEqual(j.drivetrain.map((x) => x.id), ['stock', 'awd'], 'the J50 has an AWD swap and no FWD swap');
  assert.deepEqual(j.engine.map((x) => x.id), ['stock', 'street', 'sport', 'race', 'swap-v12-hybrid']);
  assert.deepEqual(j.aspiration.map((x) => x.id), ['stock', 'bigger', 'race'], 'twin-turbo from the factory: upgrades, not swaps');
  for (const opts of Object.values(j)) for (const x of opts) assert.ok(!x.swapUnverified, x.id);
  assert.equal(traits.aspiration, 'turbo', 'verified data beats the name guess (was NA)');
  assert.deepEqual(verifiedSwaps(J50_NAME, 'drivetrain'), { known: true, complete: true, list: [{ kind: 'drivetrain', to: 'AWD', part: partKey('Drivetrain Swap', 'AWD') }] });
  assert.deepEqual(verifiedSwaps('Test Car', 'drivetrain'), { known: false });

  const u = Object.fromEntries(resolveOptions(UNKNOWN).map((c) => [c.id, c.options]));
  assert.deepEqual(u.drivetrain.map((x) => x.id), ['stock', 'awd', 'fwd']);
  assert.deepEqual(u.engine.map((x) => x.id), ['stock', 'street', 'sport', 'race'], 'no engine swap without data');
  for (const x of [...u.drivetrain, ...u.aspiration]) {
    if (x.id === 'stock') continue;
    assert.equal(x.swapUnverified, true, x.id);
    assert.equal(x.swapNote, SWAP_UNVERIFIED_NOTE);
  }
  assert.equal(SWAP_UNVERIFIED_NOTE, 'Estimated: may not exist for this car');
  // A boosted car's bigger/race turbo are upgrades, not swaps: no warning.
  const boosted = resolveOptions({ ...UNKNOWN, aspiration: 'turbo' }).find((c) => c.id === 'aspiration').options;
  assert.ok(boosted.every((x) => !x.swapUnverified));
  for (const [cat, opts] of Object.entries(u)) if (!['drivetrain', 'aspiration'].includes(cat)) for (const x of opts) assert.ok(!x.swapUnverified, `${cat}.${x.id}`);
});

test('labels: verified, estimated and mixed numbers each say so in words', () => {
  const o = optionsOf(J50);
  const u = optionsOf(UNKNOWN);
  const v = provenanceOf(o.weight.race);
  assert.equal(v.line, '✓ Verified: PI and price');
  assert.deepEqual([v.pi.kind, v.price.kind], ['verified', 'verified']);
  assert.match(v.title, /Real data: Jess, in-game, 2 Dec 2026\./);
  const e = provenanceOf(u.weight.race);
  assert.equal(e.line, '≈ Estimated: PI and price');
  assert.match(e.title, /Garage's formula/);
  const s = provenanceOf(o.engine.race);
  assert.equal(s.line, 'PI ≈ estimated · Price ✓ verified');
  assert.match(s.title, /Sum of 7 parts/);
  assert.match(s.title, /camshaft/);
  assert.equal(provenanceOf(o.engine.sport).line, '≈ Estimated: PI and price');
  assert.match(provenanceOf(o.engine.sport).title, /scaled to match the real Race part/);
  // Re-spec: a PI change is only verified when both ends are; labour is Garage's own rule.
  assert.equal(provenanceOf(o.weight.race, o.weight.stock, 'add').line, '✓ Verified: PI and price');
  assert.equal(provenanceOf(o.weight.race, o.weight.sport, 'add').line, 'PI ≈ estimated · Price ✓ verified');
  const strip = provenanceOf(o.weight.stock, o.weight.race, 'strip');
  assert.equal(strip.price.text, 'Labour ≈ estimated');
  assert.match(strip.title, /Labour is Garage's own rule/);
  // Every label has a word and a symbol: never colour alone.
  for (const p of [v, e, s, strip]) {
    assert.match(p.line, /verified|estimated/i);
    assert.match(p.line, /[✓≈]/);
  }
});

test('labels: the build screen renders them as text, and the browser can load the data file', async () => {
  const js = await fs.readFile(path.join(ROOT, 'public', 'app.js'), 'utf8');
  const css = await fs.readFile(path.join(ROOT, 'public', 'app.css'), 'utf8');
  const server = await fs.readFile(path.join(ROOT, 'server.mjs'), 'utf8');
  assert.match(js, /import \{ provenanceOf, carDataLine \} from '\/lib\/verified\.mjs';/);
  assert.match(js, /class: 'opt-src', 'data-pi': src\.pi\.kind, 'data-price': src\.price\.kind, title: src\.title \|\| null, text: src\.line/);
  assert.match(js, /o\.swapUnverified \? h\('span', \{ class: 'opt-swap', text: `≈ \$\{o\.swapNote\}` \}\)/);
  assert.match(js, /class: 'rail-data', id: 'rail-data', text: carDataLine\(car\.car\)/);
  assert.match(css, /\.opt-src \{/);
  assert.match(css, /\.opt-swap \{/);
  assert.match(server, /'\/lib\/verified\.mjs': \['lib\/verified\.mjs', JS\]/);
});

test('other sources: a third-party source is ignored until its licence is cleared', () => {
  assert.equal(usableSource('jess-ingame-2026-12-02'), true);
  assert.equal(usableSource('nope'), false);
  assert.equal(usableSource('toString'), false);
  const wiki = { kind: 'third-party', label: 'Some wiki', url: 'https://example.invalid/', licence: '', licenceCleared: false };
  assert.equal(usableSource('wiki', { wiki }), false);
  assert.equal(usableSource('wiki', { wiki: { ...wiki, licenceCleared: true } }), true);
  assert.equal(usableSource('own', { own: { kind: 'own' } }), true);
});

test('transmission adds no PI on any car (calibrated from the J50)', () => {
  const u = optionsOf(UNKNOWN);
  assert.equal(u.transmission.sport.pi, 0);
  assert.equal(u.transmission.race.pi, 0);
  assert.equal(u.transmission.race.credits, 6000, 'the price is unchanged');
  // The AWD swap stays as it was: +12 traction, less its 4% weight, nets +5 (the J50's real one is +6).
  assert.equal(u.drivetrain.awd.pi, 5);
});

// ---------- docs/calibration.md matches the code ----------

const n = (s) => Number(String(s).replace(/,/g, '').replace('−', '-').replace('+', ''));

async function tableRows(heading) {
  const md = await fs.readFile(path.join(ROOT, 'docs', 'calibration.md'), 'utf8');
  const at = md.indexOf(heading);
  assert.ok(at >= 0, heading);
  const rows = [];
  for (const line of md.slice(at).split(/\r?\n/).slice(1)) {
    if (/^#/.test(line)) break;
    const m = /^\| `([a-z]+)\.([a-z0-9-]+)` \|(.*)\|$/.exec(line);
    if (m) rows.push({ cat: m[1], opt: m[2], cells: m[3].split('|').map((c) => c.trim()) });
  }
  return rows;
}

test('calibration.md: the J50 table matches the data and the code', async () => {
  const rows = await tableRows('## The 2017 Ferrari J50');
  assert.equal(rows.length, 10);
  const j = optionsOf(J50);
  const generic = optionsOf({ drivetrain: 'RWD', aspiration: 'turbo' });
  for (const { cat, opt, cells } of rows) {
    const [, realCr, realPi, , , fCr, fPi, nowCr, nowPi, label] = cells;
    const id = `${cat}.${opt}`;
    const v = verifiedOption(J50_NAME, cat, opt);
    assert.deepEqual([n(realCr), n(realPi)], [v.credits, v.pi], `${id} real`);
    const x = j[cat][opt];
    assert.deepEqual([n(nowCr), n(nowPi)], [x.credits, x.pi], `${id} J50 now`);
    const g = generic[cat][opt];
    if (g) assert.deepEqual([n(fCr), n(fPi)], [g.formulaCredits, g.formulaPi], `${id} formula now`);
    else assert.deepEqual([fCr, fPi], ['—', '—'], `${id} has no formula option`);
    assert.equal(/PI ≈ estimated/.test(label), x.piSrc === 'summed', `${id} label`);
  }
});

test('calibration.md: the scaled-estimates table matches the code', async () => {
  const rows = await tableRows('### Scaled estimates on the J50');
  assert.equal(rows.length, 9);
  const j = optionsOf(J50);
  const generic = optionsOf({ drivetrain: 'RWD', aspiration: 'turbo' });
  for (const { cat, opt, cells } of rows) {
    const [from, fCr, fPi, nowCr, nowPi] = cells;
    const x = j[cat][opt];
    assert.equal(from, `\`${cat}.${x.scaledFrom}\``, `${cat}.${opt} anchor`);
    assert.deepEqual([n(fCr), n(fPi)], [generic[cat][opt].formulaCredits, generic[cat][opt].formulaPi], `${cat}.${opt} formula`);
    assert.deepEqual([n(nowCr), n(nowPi)], [x.credits, x.pi], `${cat}.${opt} J50 now`);
  }
  // ...and it lists every scaled option on the J50, no more, no fewer.
  const scaled = resolveOptions(J50).flatMap((c) => c.options.filter((o) => o.scaledFrom).map((o) => `${c.id}.${o.id}`));
  assert.deepEqual(rows.map((r) => `${r.cat}.${r.opt}`).sort(), scaled.sort());
});

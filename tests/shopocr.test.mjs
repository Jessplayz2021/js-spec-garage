// The upgrade-shop screenshot reader: OCR lines in, a parts observation out. Fixtures are text
// built from the Ferrari J50 rows in js-spec-idm#32 (tests/fixtures/shop-screens.mjs).
import './fixtures/no-real-apps.mjs'; // never a real app or the internet
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseShopScreen, splitLevel, effectIn, priceIn, classPiIn, validateManual } from '../lib/shopocr.mjs';
import { parseOcrOutput, windowsOcr } from '../lib/ocr.mjs';
import { J50_SEED, partKeyOf } from '../lib/partsdata.mjs';
import { J50_SCREENS, screen } from './fixtures/shop-screens.mjs';

const check = (got, exp, label) => {
  assert.equal(got.needsLook, false, `${label}: ${got.reasons.join(' ')}`);
  assert.equal(got.shop, true, label);
  assert.equal(got.car, '2017 Ferrari J50', label);
  assert.equal(got.stockClass, 'S1', label);
  assert.equal(got.stockPi, 772, label);
  assert.equal(partKeyOf(got.part, got.level), partKeyOf(exp.part, exp.level), label);
  assert.equal(got.priceCr, exp.priceCr, label);
  assert.deepEqual(got.effect, exp.effect, label);
  assert.equal(got.piAfter, exp.piAfter, label);
  assert.equal(got.classAfter, exp.classAfter ?? 'S1', label);
  assert.equal(got.piDelta, exp.piAfter - 772, label);
};

test('shop OCR: every J50 row from #32 reads back exactly', () => {
  assert.equal(J50_SCREENS.length, 22);
  for (const { on, expected } of J50_SCREENS) check(parseShopScreen(screen(on)), expected, on.part);
});

test('shop OCR: the fixtures agree with the seed data from #32', () => {
  assert.equal(J50_SEED.rows.length, J50_SCREENS.length);
  for (const { expected } of J50_SCREENS) {
    const seed = J50_SEED.rows.find((r) => partKeyOf(r.part, r.level) === partKeyOf(expected.part, expected.level));
    assert.ok(seed, `${expected.level} ${expected.part} is in the seed`);
    assert.equal(seed.priceCr, expected.priceCr);
    assert.equal(seed.piAfter, expected.piAfter);
    assert.deepEqual(seed.effect, expected.effect);
  }
});

test('shop OCR: header, bar and PI box read the same however OCR splits them', () => {
  for (const { on, expected } of J50_SCREENS) {
    for (const opts of [{ header: 'merged' }, { header: 'badge' }, { bar: 'merged' }, { piBox: 'badge' }, { tiles: 3 }, { tiles: 0 }]) {
      check(parseShopScreen(screen(on, opts)), expected, `${on.part} ${JSON.stringify(opts)}`);
    }
  }
});

test('shop OCR: the special cases', () => {
  const byPart = (p) => J50_SCREENS.find((s) => s.on.part === p);
  const weight = parseShopScreen(screen(byPart('Race Weight Reduction').on));
  assert.deepEqual(weight.effect, { kg: -241 });
  assert.equal(weight.piDelta, 24);
  const trans = parseShopScreen(screen(byPart('Race Transmission').on));
  assert.deepEqual(trans.effect, { s: -0.04 }, 'a cut-off "IFT TIME" label still reads as shift time');
  const swap = parseShopScreen(screen(byPart('Engine Swap: 6.3L V12 Hybrid').on));
  assert.equal(swap.part, 'Engine Swap: 6.3L V12 Hybrid');
  assert.equal(swap.level, '');
  assert.equal(swap.classAfter, 'S2', 'S2 808: the swap moves the car up a class');
  assert.equal(swap.piDelta, 36);
  assert.equal(swap.priceCr, 77500);
});

test('shop OCR: low confidence is flagged, not guessed', () => {
  const on = J50_SCREENS[0].on;
  const noBox = parseShopScreen(screen(on, { piBox: 'none' }));
  assert.equal(noBox.needsLook, true);
  assert.equal(noBox.piAfter, null);
  assert.match(noBox.reasons.join(' '), /PI box/);

  const noHeader = parseShopScreen(screen(on, { header: 'none' }));
  assert.equal(noHeader.needsLook, true);
  assert.equal(noHeader.stockPi, null);
  assert.equal(noHeader.piDelta, null);

  // Two highlighted-looking bars, each with a PI box: which one was selected?
  const two = screen(on, { tiles: 0, extra: [{ text: 'Sport Intake', x: 120, y: 820, w: 200, h: 28 }, { text: 'CR 900', x: 700, y: 822, w: 110, h: 28 }, { text: 'S1 774', x: 1050, y: 822, w: 112, h: 28 }] });
  const amb = parseShopScreen(two);
  assert.equal(amb.needsLook, true);
  assert.match(amb.reasons.join(' '), /More than one/);

  // A class that doesn't fit the PI ("S1 850") isn't a PI box at all.
  const wrong = parseShopScreen(screen({ ...on, pi: 'S1 850' }));
  assert.equal(wrong.piAfter, null);
  assert.equal(wrong.needsLook, true);

  // An absurd jump is suspicious.
  const jump = parseShopScreen(screen({ ...on, pi: 'X 999' }));
  assert.equal(jump.needsLook, true);
  assert.match(jump.reasons.join(' '), /PI change/);

  // No price on the part's row.
  const noPrice = parseShopScreen(screen({ ...on, price: 'Owned' }, { tiles: 0 }));
  assert.equal(noPrice.needsLook, true);
  assert.equal(noPrice.priceCr, null);
});

test('shop OCR: a screenshot of something else is not the upgrade shop', () => {
  const other = { width: 1920, height: 1080, lines: [{ text: 'Horizon Festival', x: 800, y: 100, w: 300, h: 40 }, { text: 'Press Enter to continue', x: 760, y: 980, w: 400, h: 30 }] };
  assert.equal(parseShopScreen(other).shop, false);
  // Race results: a class + PI, the car, a PI badge and prize credits, but no part. Skipped, not "needs a look".
  const results = { width: 1920, height: 1080, lines: [{ text: 'S1 772', x: 40, y: 40, w: 110, h: 30 }, { text: '2017 Ferrari J50', x: 165, y: 40, w: 220, h: 30 }, { text: 'RACE RESULTS', x: 800, y: 120, w: 300, h: 40 }, { text: 'S1 800', x: 1050, y: 300, w: 110, h: 30 }, { text: 'CR 25,000', x: 1300, y: 300, w: 160, h: 30 }] };
  assert.equal(parseShopScreen(results).shop, false);
  // A part and a price but no class or PI anywhere: not the shop either.
  assert.equal(parseShopScreen({ width: 1920, height: 1080, lines: [{ text: 'New Brakes', x: 100, y: 500, w: 200, h: 30 }, { text: 'CR 500', x: 700, y: 500, w: 100, h: 30 }] }).shop, false);
  for (const bad of [{}, null, undefined, { lines: 'x' }, { lines: [null, { text: 42 }, { text: '' }] }]) {
    const r = parseShopScreen(bad);
    assert.equal(r.shop, false);
    assert.equal(r.needsLook, true);
  }
});

test('shop OCR: the small readers', () => {
  assert.deepEqual(splitLevel('Race Intake'), { part: 'Intake', level: 'Race' });
  assert.deepEqual(splitLevel('Semi-Slick Race Tyre Compound'), { part: 'Race Tyre Compound', level: 'Semi-Slick' });
  assert.deepEqual(splitLevel('AWD Drivetrain'), { part: 'Drivetrain', level: 'AWD' });
  assert.deepEqual(splitLevel('Race'), { part: 'Race', level: '' });
  assert.deepEqual(effectIn('IFT TIME -0.04s').effect, { s: -0.04 });
  assert.deepEqual(effectIn('GRIP +0.07').effect, { grip: 0.07 });
  assert.deepEqual(effectIn('POWER +18 HP').effect, { hp: 18 });
  assert.equal(effectIn('SPEED 8.5'), null);
  assert.equal(priceIn('CR 1,8OO').cr, 1800);
  assert.equal(priceIn('77,500 CR').cr, 77500);
  assert.equal(priceIn('Owned'), null);
  assert.deepEqual(classPiIn('Sl 772 2017 Ferrari J50').pi, 772);
  assert.equal(classPiIn('Alpine A110'), null, 'A 110 is not a class and PI');
  assert.equal(classPiIn('275/30R20'), null);
});

test('manual form: checked like the reader', () => {
  const ok = validateManual({ car: '2017 Ferrari J50', stockPi: '772', part: 'Race Intake', priceCr: '1,800', piAfter: '775', effectKind: 'hp', effectValue: '+18' });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.obs, { car: '2017 Ferrari J50', stockClass: 'S1', stockPi: 772, part: 'Intake', level: 'Race', priceCr: 1800, effect: { hp: 18 }, piAfter: 775, classAfter: 'S1', piDelta: 3 });
  assert.equal(validateManual({ car: 'x', stockPi: '772', part: 'Diff', level: 'Race', priceCr: '2250', piAfter: '772' }).obs.effect, null);
  for (const bad of [{}, { car: 'x' }, { car: 'x', part: 'y' }, { car: 'x', part: 'y', stockPi: 50, piAfter: 700, priceCr: 1 }, { car: 'x', part: 'y', stockPi: 700, piAfter: 700, priceCr: -5 }, { car: 'x', part: 'y', stockPi: 700, piAfter: 700, priceCr: 5, effectKind: 'warp', effectValue: 1 }]) {
    assert.equal(validateManual(bad).ok, false, JSON.stringify(bad));
  }
});

test('OCR runner: output parsing, errors, and no OCR off Windows', async () => {
  const out = parseOcrOutput('{"type":"image","width":1920,"height":1080,"language":"en-GB"}\r\n{"type":"line","text":"Race Intake","x":1,"y":2,"w":3,"h":4}\nnoise\n{bad json\n');
  assert.deepEqual(out, { width: 1920, height: 1080, language: 'en-GB', lines: [{ text: 'Race Intake', x: 1, y: 2, w: 3, h: 4 }] });
  assert.throws(() => parseOcrOutput('{"type":"error","message":"no language"}'), /no language/);
  await assert.rejects(windowsOcr('a.png', { platform: 'linux' }), /only works on Windows/);

  // The runner is called with powershell.exe, a fixed argument list and no shell.
  const calls = [];
  const fake = (cmd, args, opts, cb) => { calls.push({ cmd, args, opts }); cb(null, '{"type":"image","width":10,"height":10}\n{"type":"line","text":"hi","x":0,"y":0,"w":5,"h":5}\n', ''); };
  const r = await windowsOcr('shot one.png', { platform: 'win32', run: fake });
  assert.equal(r.lines[0].text, 'hi');
  assert.equal(calls[0].cmd, 'powershell.exe');
  assert.deepEqual(calls[0].args.slice(0, 5), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File']);
  assert.match(calls[0].args[5], /scripts[\\/]ocr\.ps1$/);
  assert.match(calls[0].args[6], /shot one\.png$/, 'the image path is one argument, spaces and all');
  assert.equal(calls[0].opts.shell, undefined);
  assert.ok(calls[0].opts.timeout > 0);

  const failing = (cmd, args, opts, cb) => cb(Object.assign(new Error('boom'), { killed: true }), '', '');
  await assert.rejects(windowsOcr('x.png', { platform: 'win32', run: failing }), /too long/);
  const missing = (cmd, args, opts, cb) => cb(Object.assign(new Error('spawn powershell.exe ENOENT'), { code: 'ENOENT' }), '', '');
  await assert.rejects(windowsOcr('x.png', { platform: 'win32', run: missing }), /PowerShell was not found/);
  const scriptError = (cmd, args, opts, cb) => cb(Object.assign(new Error('exit 1'), { code: 1 }), '{"type":"error","message":"Windows OCR has no language installed"}\n', '');
  await assert.rejects(windowsOcr('x.png', { platform: 'win32', run: scriptError }), /no language installed/);
});

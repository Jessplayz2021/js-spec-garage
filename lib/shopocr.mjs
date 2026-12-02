// Reads the OCR text of one FH6 upgrade-shop screenshot into a parts observation. Pure.
//
// The upgrade shop's layout is fixed, so fields are picked by where they are on screen and by
// what they look like:
//   - header, top left:    the stock class and PI, then the car ("S1 772 2017 Ferrari J50")
//   - the highlighted bar: the part name ("Race Intake") and its price ("CR 1,800") on one row
//   - the PI box:          class and PI with that part fitted ("S1 775"), to the right of the bar
//   - the effect:          "POWER +18 hp", "WEIGHT -241 kg", "SHIFT TIME -0.04s", "GRIP +0.07"...
// Anything missing, doubtful or ambiguous is reported in `reasons`, and the row is marked
// `needsLook` rather than guessed. The region limits below are estimates from Jess's
// descriptions of the screen: if real screenshots land in "needs a look", tune them here.

import { classForPi } from './classes.mjs';

export const HEADER = { maxY: 0.22, maxX: 0.62 }; // fraction of the screen
export const MAX_PRICE = 5_000_000;
export const MAX_PI_JUMP = 200;

const PART_WORDS = /\b(intake|fuel system|ignition|exhaust|valves|camshaft|cams?\b|displacement|pistons|compression|turbo|twin turbo|single turbo|supercharger|centrifugal|intercooler|oil|cooling|flywheel|weight reduction|chassis reinforcement|roll cage|anti-?roll bars?|springs?|dampers|brakes?|clutch|transmission|gearbox|driveline|diff|differential|tyre|tire|tyres|tires|compound|track width|rims?|engine swap|drivetrain|aspiration|bumper|wing|spoiler|splitter|side skirts|hood|bonnet|ballast|nitrous|motor|battery)\b/i;
const LEVEL = /^(stock|street|sport|race|rally|drift|off-?road|snow|vintage|upgraded|semi-slick|slick|pro|elite|awd|rwd|fwd|\d{3}\s*mm)\b[\s:]*/i;
const CLASS_ALONE = /^(S\s?[1lI|]|S\s?[2Z]|[DCBARX])$/;
const CLASS_PI = /(?:^|[^A-Za-z0-9])(S\s?[1lI|]|S\s?[2Z]|[DCBARX])\s*[-:]?\s*([0-9OoIl]{3})(?![0-9A-Za-z])/g;
const PRICE = /(?:\bCR\s*([0-9Oo][0-9Oo,.]{0,12}[0-9Oo]|[0-9]))|(?:([0-9][0-9,.]{0,12})\s*CR\b)/i;
const EFFECT = /([A-Za-z][A-Za-z .]{0,24}?)\s*([+-])\s*([0-9]+(?:[.,][0-9]+)?)\s*(hp|bhp|kg|cm|s|sec|mm|nm|%)?(?![A-Za-z])/i;

const digits = (s) => String(s).replace(/[Oo]/g, '0').replace(/[Il|]/g, '1');
const fixClass = (raw) => {
  const c = raw.replace(/\s+/g, '').toUpperCase();
  if (/^S[1LI|]$/.test(c)) return 'S1';
  if (/^S[2Z]$/.test(c)) return 'S2';
  return c;
};

/** Tidy OCR text: one kind of minus, single spaces. */
export function cleanText(t) {
  return String(t ?? '').replace(/[−–—‒]/g, '-').replace(/[ \s]+/g, ' ').trim();
}

/** "S1 775" anywhere in the text: { cls, pi, index, end } when the class matches the PI, else null. */
export function classPiIn(text) {
  for (const m of String(text).matchAll(CLASS_PI)) {
    const cls = fixClass(m[1]);
    const pi = Number(digits(m[2]));
    if (!(pi >= 100 && pi <= 999) || classForPi(pi) !== cls) continue;
    return { cls, pi, index: m.index + m[0].indexOf(m[1]), end: m.index + m[0].length };
  }
  return null;
}

/** "CR 1,800" or "1,800 CR" -> 1800. Null when there is no price. */
export function priceIn(text) {
  const m = PRICE.exec(text);
  if (!m) return null;
  const n = Number(digits(m[1] ?? m[2]).replace(/[,.\s]/g, ''));
  return Number.isFinite(n) ? { cr: n, index: m.index } : null;
}

/** An effect line -> { hp } | { kg } | { cm } | { s } | { grip } plus the label, or null. */
export function effectIn(text) {
  const m = EFFECT.exec(text);
  if (!m) return null;
  const label = m[1].trim().toUpperCase();
  const sign = m[2] === '-' ? -1 : 1;
  const value = sign * Number(m[3].replace(',', '.'));
  const unit = (m[4] ?? '').toLowerCase();
  if (!Number.isFinite(value)) return null;
  if (unit === 'hp' || unit === 'bhp') return { label, effect: { hp: value } };
  if (unit === 'kg') return { label, effect: { kg: value } };
  if (unit === 'cm') return { label, effect: { cm: value } };
  if (unit === 's' || unit === 'sec') return { label, effect: { s: value } };
  if (!unit && /GRIP/.test(label)) return { label, effect: { grip: value } };
  if (!unit && /POWER/.test(label)) return { label, effect: { hp: value } };
  if (!unit && /WEIGHT/.test(label)) return { label, effect: { kg: value } };
  if (!unit && /(SH)?IFT|TIME/.test(label)) return { label, effect: { s: value } };
  return null;
}

/** Split "Race Intake" into { part: 'Intake', level: 'Race' }; "Engine Swap: 6.3L V12 Hybrid" has no level. */
export function splitLevel(name) {
  const t = cleanText(name).replace(/[\s:,-]+$/, '');
  const m = LEVEL.exec(t);
  if (!m || m[0].length >= t.length) return { part: t, level: '' };
  const raw = m[1];
  const level = /mm$/i.test(raw) ? raw.replace(/\s*mm$/i, ' mm') : raw.length <= 3 ? raw.toUpperCase() : raw[0].toUpperCase() + raw.slice(1).toLowerCase().replace(/-(\w)/, (_, c) => `-${c.toUpperCase()}`);
  return { part: t.slice(m[0].length).trim(), level };
}

function prepare({ width, height, lines }) {
  const raw = (Array.isArray(lines) ? lines : []).filter((l) => l && typeof l.text === 'string' && cleanText(l.text));
  const W = width > 0 ? width : Math.max(1, ...raw.map((l) => (l.x ?? 0) + (l.w ?? 0)));
  const H = height > 0 ? height : Math.max(1, ...raw.map((l) => (l.y ?? 0) + (l.h ?? 0)));
  return raw.map((l, i) => {
    const x = Number(l.x) || 0; const y = Number(l.y) || 0; const w = Number(l.w) || 0; const h = Number(l.h) || 1;
    return { i, text: cleanText(l.text), x, y, w, h, cx: (x + w / 2) / W, cy: (y + h / 2) / H, nx: x / W, nr: (x + w) / W, nh: h / H };
  });
}

const sameRow = (a, b) => Math.abs(a.cy - b.cy) <= Math.max(a.nh, b.nh) * 0.8;
const inHeader = (l) => l.cy <= HEADER.maxY && l.nx <= HEADER.maxX;

/** Class + PI tokens, including a class badge and its number read as two separate lines. */
function classTokens(ls) {
  const out = [];
  for (const l of ls) {
    const t = classPiIn(l.text);
    if (t) { out.push({ line: l, cls: t.cls, pi: t.pi, rest: l.text.slice(t.end).trim(), before: l.text.slice(0, t.index).trim() }); continue; }
    if (CLASS_ALONE.test(l.text.replace(/\s+/g, ''))) {
      const n = ls.filter((o) => o !== l && sameRow(o, l) && o.nx >= l.nx && o.nx - l.nr < 0.05 && /^[0-9OoIl]{3}\b/.test(o.text)).sort((a, b) => a.nx - b.nx)[0];
      const t2 = n && classPiIn(`${l.text} ${n.text}`);
      if (t2) out.push({ line: l, cls: t2.cls, pi: t2.pi, rest: n.text.slice(3).trim(), before: '', also: n });
    }
  }
  return out;
}

/**
 * The observation in one screenshot's OCR lines ({ width, height, lines: [{ text, x, y, w, h }] }).
 * Returns { shop, car, stockClass, stockPi, part, level, priceCr, effect, piAfter, classAfter,
 * piDelta, needsLook, reasons }. `shop` is false when this doesn't look like the upgrade shop at all.
 */
export function parseShopScreen(ocr) {
  const ls = prepare(ocr ?? {});
  const reasons = [];
  const tokens = classTokens(ls);
  const used = new Set();

  // ---- header: stock class, PI and car ----
  const head = tokens.filter((t) => inHeader(t.line)).sort((a, b) => a.line.cy - b.line.cy || a.line.nx - b.line.nx)[0] ?? null;
  let car = '';
  if (head) {
    used.add(head.line); if (head.also) used.add(head.also);
    const nameOk = (s) => /[A-Za-z]{2}/.test(s);
    if (nameOk(head.rest)) car = head.rest;
    else {
      const right = ls.filter((l) => !used.has(l) && sameRow(l, head.line) && l.nx > head.line.nx && inHeader(l) && nameOk(l.text) && !priceIn(l.text)).sort((a, b) => a.nx - b.nx)[0];
      const below = ls.filter((l) => !used.has(l) && inHeader(l) && l.cy > head.line.cy && l.cy - head.line.cy < 0.08 && nameOk(l.text) && !priceIn(l.text) && !classPiIn(l.text)).sort((a, b) => a.cy - b.cy)[0];
      const pick = right ?? below;
      if (pick) { car = pick.text; used.add(pick); }
    }
  }
  car = car.replace(/^[^A-Za-z0-9]+/, '').replace(/\s+/g, ' ').slice(0, 120);

  // ---- the bar: part name and price on one row ----
  const body = ls.filter((l) => !inHeader(l) && !used.has(l));
  const prices = body.map((l) => ({ line: l, p: priceIn(l.text) })).filter((x) => x.p && x.p.cr >= 0);
  const parts = body.filter((l) => PART_WORDS.test(l.text.slice(0, priceIn(l.text)?.index ?? undefined)));
  const piBoxes = tokens.filter((t) => !inHeader(t.line) && t !== head);
  const pairs = [];
  for (const pl of parts) {
    const own = priceIn(pl.text);
    if (own && own.index > 0) pairs.push({ part: pl, price: { line: pl, p: own } });
    else for (const pr of prices) if (pr.line !== pl && sameRow(pr.line, pl) && pr.line.nx > pl.nx) pairs.push({ part: pl, price: pr });
  }
  // A bar with the PI box on its row, to the right, is the highlighted one.
  const boxFor = (pair) => piBoxes.filter((t) => sameRow(t.line, pair.part) && t.line.nx > pair.part.nx).sort((a, b) => a.line.nx - b.line.nx)[0] ?? null;
  let chosen = null;
  let box = null;
  if (pairs.length === 1) {
    chosen = pairs[0];
    box = boxFor(chosen);
  } else if (pairs.length > 1) {
    const withBox = pairs.filter((p) => boxFor(p));
    if (withBox.length === 1) { chosen = withBox[0]; box = boxFor(chosen); }
    else {
      chosen = pairs[0];
      box = boxFor(chosen);
      reasons.push('More than one part and price on screen; check which one was highlighted.');
    }
  }
  if (!box) {
    if (piBoxes.length === 1) box = piBoxes[0];
    else if (piBoxes.length > 1) reasons.push('More than one PI box on screen.');
  }

  let partName = '';
  let priceCr = null;
  if (chosen) {
    const t = chosen.part.text;
    const own = priceIn(t);
    partName = (own && own.index > 0 ? t.slice(0, own.index) : t).trim();
    priceCr = chosen.price.p.cr;
  } else if (parts.length) {
    partName = parts[0].text.slice(0, priceIn(parts[0].text)?.index ?? undefined).trim();
    reasons.push(prices.length ? 'The part name and a price are not on one row.' : 'No price found.');
  }
  // A PI box read on the part's own line ("Race Intake CR 1,800 S1 775") would be in the name.
  const inName = classPiIn(partName);
  if (inName) partName = partName.slice(0, inName.index).trim();
  const { part, level } = splitLevel(partName);

  // ---- effect: the closest effect line to the bar ----
  const anchor = chosen?.part ?? box?.line ?? null;
  const effects = body.map((l) => ({ line: l, e: effectIn(l.text) })).filter((x) => x.e && !priceIn(x.line.text));
  effects.sort((a, b) => (anchor ? Math.abs(a.line.cy - anchor.cy) - Math.abs(b.line.cy - anchor.cy) : a.line.cy - b.line.cy));
  const eff = effects[0] && (!anchor || Math.abs(effects[0].line.cy - anchor.cy) < 0.2) ? effects[0].e : null;

  // ---- result and checks ----
  const stockPi = head?.pi ?? null;
  const piAfter = box?.pi ?? null;
  const out = {
    // The upgrade shop always shows a part name, a price, and a class + PI (the header or the PI
    // box). Race results, photo mode and menus don't have all three, so they are skipped quietly
    // instead of filling "Needs a look" (this matters when reading a backlog of screenshots).
    shop: parts.length > 0 && prices.length > 0 && !!(head || piBoxes.length),
    car,
    stockClass: head?.cls ?? '',
    stockPi,
    part,
    level,
    priceCr,
    effect: eff ? eff.effect : null,
    effectLabel: eff ? eff.label : '',
    piAfter,
    classAfter: box?.cls ?? '',
    piDelta: stockPi !== null && piAfter !== null ? piAfter - stockPi : null,
  };
  if (!head) reasons.push('No stock class and PI found at the top left.');
  if (!car) reasons.push('No car name found at the top left.');
  if (!part) reasons.push('No part name found.');
  if (priceCr === null && !reasons.some((r) => /price/i.test(r))) reasons.push('No price found.');
  if (priceCr !== null && priceCr > MAX_PRICE) reasons.push(`A price of ${priceCr} CR looks wrong.`);
  if (piAfter === null && !reasons.some((r) => /PI box/.test(r))) reasons.push('No PI box found next to the part.');
  if (out.piDelta !== null && Math.abs(out.piDelta) > MAX_PI_JUMP) reasons.push(`A PI change of ${out.piDelta} looks wrong.`);
  return { ...out, needsLook: reasons.length > 0, reasons };
}

/** Same shape as parseShopScreen, from a typed-in form (the manual fallback). Returns { ok, obs } or { ok: false, error }. */
export function validateManual(input) {
  const str = (k, max) => cleanText(input?.[k]).slice(0, max);
  const car = str('car', 120);
  const partName = str('part', 120);
  const level = str('level', 40);
  if (!car) return { ok: false, error: 'Which car?' };
  if (!partName) return { ok: false, error: 'Which part?' };
  const int = (k, lo, hi) => {
    const v = input?.[k];
    if (v === '' || v === null || v === undefined) return null;
    const n = typeof v === 'number' ? v : Number(String(v).replace(/[,\s]/g, '').replace(/^CR/i, ''));
    return Number.isInteger(n) && n >= lo && n <= hi ? n : NaN;
  };
  const stockPi = int('stockPi', 100, 999);
  const piAfter = int('piAfter', 100, 999);
  const priceCr = int('priceCr', 0, MAX_PRICE);
  if (Number.isNaN(stockPi) || stockPi === null) return { ok: false, error: 'Stock PI is a whole number from 100 to 999.' };
  if (Number.isNaN(piAfter) || piAfter === null) return { ok: false, error: 'PI with the part is a whole number from 100 to 999.' };
  if (Number.isNaN(priceCr) || priceCr === null) return { ok: false, error: 'Price is a whole number of credits.' };
  let effect = null;
  const kind = String(input?.effectKind ?? '');
  const ev = input?.effectValue;
  if (kind && ev !== '' && ev !== null && ev !== undefined) {
    if (!['hp', 'kg', 'cm', 's', 'grip'].includes(kind)) return { ok: false, error: 'Effect is hp, kg, cm, s or grip.' };
    const n = Number(String(ev).replace(/[−–]/g, '-').replace(',', '.'));
    if (!Number.isFinite(n) || Math.abs(n) > 10000) return { ok: false, error: 'The effect needs a number, like -241 or +0.07.' };
    effect = { [kind]: n };
  }
  const split = level ? { part: partName, level } : splitLevel(partName);
  return {
    ok: true,
    obs: { car, stockClass: classForPi(stockPi), stockPi, part: split.part, level: split.level, priceCr, effect, piAfter, classAfter: classForPi(piAfter), piDelta: piAfter - stockPi },
  };
}

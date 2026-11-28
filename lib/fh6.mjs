// The official Forza Horizon 6 car list, downloaded onto your own PC.
//
// The list is © Microsoft and comes with no reuse licence, so it is never part of this repo: you
// fetch it yourself (npm run fh6, or "Get the FH6 car list" in the app) and it is saved to
// data/fh6-cars.json, which is git-ignored. Nothing is fetched unless you ask.
//
// The page is a plain HTML table:  Make | Car Name | Car Type | Car Class | Country | Collection | Add-Ons
// "Car Class" is the stock PI and class, e.g. "769 S1". The parser also accepts the same table as
// Markdown pipes, or JSON (an array of row objects, or any JSON that carries the table's HTML), and
// skips anything it can't read rather than guessing.
//
//   node lib/fh6.mjs                      fetch the official page and save it
//   node lib/fh6.mjs --from page.html     import a page you saved from your browser instead
//                    [--source <url>]     ...and record where you saved it from
//   node lib/fh6.mjs --out other.json     save somewhere else

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { classForPi, CLASSES } from './classes.mjs';
import { drivetrainFromName } from './cars.mjs';

export const FH6_URLS = ['https://forza.net/en-GB/fh6cars', 'https://forza.net/fh6cars'];
export const FH6_USER_AGENT = 'js-spec-garage/1.0';
export const DEFAULT_FH6_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'fh6-cars.json');
const MAX_BYTES = 8 * 1024 * 1024;
const COLUMNS = ['make', 'name', 'type', 'class', 'country', 'collection', 'addOns'];

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export function decodeEntities(text) {
  return String(text ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return Number.isInteger(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}
// Tag patterns use [^<>]* rather than [^>]*, so a stray "<" with no ">" can't send a match
// scanning to the end of the page (on a big page that turns into minutes of work).
const cellText = (html) => decodeEntities(String(html).replace(/<br\s*\/?>/gi, ' ').replace(/<[^<>]*>/g, '')).replace(/\s+/g, ' ').trim();

/**
 * Rows of cell text from every <table> in some HTML, header rows included.
 * One pass over the table tags, so it takes the same time however broken the HTML is: a missing
 * </td> or </tr> ends the cell or row where the next one starts, as browsers do.
 */
function htmlRows(html) {
  const rows = [];
  let inTable = false;
  let row = null;
  let cellStart = -1;
  const endCell = (at) => {
    if (row && cellStart >= 0) row.push(cellText(html.slice(cellStart, at)));
    cellStart = -1;
  };
  const endRow = (at) => {
    endCell(at);
    if (row) rows.push(row);
    row = null;
  };
  for (const m of html.matchAll(/<(\/?)(table|tr|td|th)\b[^<>]*>/gi)) {
    const close = m[1] === '/';
    const tag = m[2].toLowerCase();
    if (tag === 'table') {
      endRow(m.index);
      inTable = !close;
    } else if (!inTable) {
      continue;
    } else if (tag === 'tr') {
      endRow(m.index);
      if (!close) row = [];
    } else if (close) {
      endCell(m.index);
    } else {
      endCell(m.index);
      row ??= [];
      cellStart = m.index + m[0].length;
    }
  }
  return rows;
}

/** Rows from Markdown pipe tables ("| a | b |"), separator rows dropped. */
function pipeRows(text) {
  return text.split(/\r?\n/)
    .filter((l) => /^\s*\|.*\|\s*$/.test(l) && !/^\s*\|[\s:|-]+\|\s*$/.test(l))
    .map((l) => l.trim().slice(1, -1).split('|').map((c) => decodeEntities(c).trim()));
}

/** Rows from JSON: arrays of row objects, or strings anywhere in it that hold the table's HTML. */
function jsonRows(value, out = [], depth = 0) {
  if (depth > 12 || value === null || value === undefined) return out;
  if (typeof value === 'string') {
    if (/<table/i.test(value)) out.push(...htmlRows(value));
    return out;
  }
  if (Array.isArray(value)) {
    for (const v of value) {
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const k = Object.fromEntries(Object.entries(v).map(([key, x]) => [key.toLowerCase().replace(/[^a-z]/g, ''), x]));
        const name = k.carname ?? k.name ?? k.car;
        const cls = k.carclass ?? k.class ?? k.pi;
        if (typeof name === 'string' && cls !== undefined) {
          out.push([k.make ?? '', name, k.cartype ?? k.type ?? '', String(cls), k.country ?? '', k.collection ?? '', k.addons ?? '']);
          continue;
        }
      }
      jsonRows(v, out, depth + 1);
    }
    return out;
  }
  if (typeof value === 'object') for (const v of Object.values(value)) jsonRows(v, out, depth + 1);
  return out;
}

const isHeader = (cells) => cells.length >= 4 && /^make$/i.test(cells[0]) && /car\s*name/i.test(cells[1]);

/** One table row as a car, or a reason it was skipped. */
export function rowToCar(cells) {
  if (!Array.isArray(cells) || cells.length < 4) return { skip: 'too few columns' };
  const c = Object.fromEntries(COLUMNS.map((k, i) => [k, String(cells[i] ?? '').trim()]));
  const m = /^(\d{3})\s*(D|C|B|A|S1|S2|R|X)$/i.exec(c.class.replace(/\s+/g, ' '));
  if (!c.name || c.name.length > 160) return { skip: 'no car name' };
  if (!m) return { skip: `unreadable class "${c.class.slice(0, 20)}"` };
  const stockPI = Number(m[1]);
  const stockClass = m[2].toUpperCase();
  if (stockPI < 100 || stockPI > 999 || !CLASSES.includes(stockClass)) return { skip: 'PI out of range' };
  if (classForPi(stockPI) !== stockClass) return { skip: `class ${stockClass} doesn't match ${stockPI} PI` };
  const y = /^(\d{4})\s/.exec(c.name);
  return {
    car: {
      make: c.make.slice(0, 60),
      name: c.name,
      year: y ? Number(y[1]) : null,
      type: c.type.slice(0, 60),
      stockPI,
      stockClass,
      country: c.country.slice(0, 40),
      collection: c.collection.slice(0, 120),
      addOns: c.addOns.slice(0, 120),
    },
  };
}

/**
 * Parse the official page (or a saved copy). Never throws on bad rows: they're counted and skipped.
 * Returns { cars, rows, skipped, reasons, format, sourceUpdated }.
 */
export function parseFh6(text) {
  const s = String(text ?? '').replace(/^﻿/, '');
  let rows = [];
  let format = '';
  const trimmed = s.trim();
  if (/^[[{]/.test(trimmed)) {
    try {
      rows = jsonRows(JSON.parse(trimmed));
      format = 'json';
    } catch { /* not JSON after all */ }
  }
  if (!rows.length && /<table/i.test(s)) { rows = htmlRows(s); format = 'html'; }
  if (!rows.length) { rows = pipeRows(s); format = rows.length ? 'markdown' : ''; }
  rows = rows.filter((r) => r.some((c) => c) && !isHeader(r));

  const cars = [];
  const seen = new Set();
  const reasons = {};
  let skipped = 0;
  for (const r of rows) {
    const out = rowToCar(r);
    const key = out.car ? out.car.name.toLowerCase().replace(/\s+/g, ' ') : '';
    if (out.car && seen.has(key)) out.skip = 'duplicate';
    if (out.skip) {
      skipped++;
      reasons[out.skip] = (reasons[out.skip] ?? 0) + 1;
      continue;
    }
    seen.add(key);
    cars.push(out.car);
  }
  const upd = /Updated\s+([A-Z][a-z]+\s+\d{4})/.exec(s.replace(/<[^<>]*>/g, ' '));
  return { cars, rows: rows.length, skipped, reasons, format, sourceUpdated: upd ? upd[1] : null };
}

// ---------- drivetrain from the name and type ----------

// Words in the official name that say it outright.
const NAME_SAYS = [
  [/\bRWD\b/i, 'RWD'],
  [/\bFWD\b/i, 'FWD'],
  [/\bAWD\b|\b4WD\b|\b4x4\b|\b6x6\b|quattro|xDrive|4MATIC|4Motion|\bQ4\b|Integrale|\bAttesa\b|\bSH-AWD\b|\bALL4\b/i, 'AWD'],
];
// Car types that are nearly always one layout.
const TYPE_AWD = /buggies|offroad|rally|pickups|4x4|utv|sports utility|utility heroes/i;
const TYPE_FWD = /^(hot hatch|retro hot hatch)$/i;

/**
 * { drivetrain, source }: 'name' when the official name says it (RWD, quattro, xDrive...), otherwise
 * 'guess' from Garage's own lookup of known cars, then the car type, then RWD.
 */
export function guessDrivetrain(name, type = '') {
  for (const [re, dt] of NAME_SAYS) if (re.test(name)) return { drivetrain: dt, source: 'name' };
  const known = drivetrainFromName(name);
  if (known) return { drivetrain: known, source: 'guess' };
  if (TYPE_AWD.test(type)) return { drivetrain: 'AWD', source: 'guess' };
  if (TYPE_FWD.test(type.trim())) return { drivetrain: 'FWD', source: 'guess' };
  return { drivetrain: 'RWD', source: 'guess' };
}

// ---------- saving and loading ----------

let tmpCount = 0;
async function writeAtomic(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${++tmpCount}.tmp`;
  try {
    await fs.writeFile(tmp, `${JSON.stringify(data, null, 1)}\n`);
    await fs.rename(tmp, file);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

/** Parse and save. Refuses to overwrite a good list with an empty one. */
export async function saveFh6(text, { file = DEFAULT_FH6_FILE, source, fetchedAt = new Date().toISOString(), minCars = 1 } = {}) {
  const parsed = parseFh6(text);
  if (parsed.cars.length < minCars) {
    throw Object.assign(new Error(parsed.rows
      ? `Couldn't read any cars from that page (${parsed.rows} rows, all skipped). Nothing was changed.`
      : 'That doesn\'t look like the FH6 car list: no table of cars in it. Nothing was changed.'), { status: 422 });
  }
  const data = {
    version: 1,
    source,
    fetchedAt,
    sourceUpdated: parsed.sourceUpdated,
    format: parsed.format,
    counts: { rows: parsed.rows, cars: parsed.cars.length, skipped: parsed.skipped, reasons: parsed.reasons },
    licence: 'Car list © Microsoft (forza.net). Downloaded for personal use on this PC; not redistributed.',
    cars: parsed.cars,
  };
  await writeAtomic(file, data);
  return data;
}

/**
 * A response body as text, or null once it passes `max` bytes. It stops reading there, so an
 * endless or huge reply can't fill the memory before the size check.
 */
export async function readCapped(res, max = MAX_BYTES) {
  const declared = Number(res.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > max) {
    await res.body?.cancel?.().catch(() => {});
    return null;
  }
  if (!res.body?.getReader) {
    const text = await res.text();
    return Buffer.byteLength(text) > max ? null : text;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Fetch the official page: one request, falling back to the second URL only if the first fails. */
export async function fetchFh6Page({ fetchImpl = globalThis.fetch, urls = FH6_URLS, timeoutMs = 20_000, maxBytes = MAX_BYTES } = {}) {
  let last = '';
  for (const url of urls) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, { headers: { 'user-agent': FH6_USER_AGENT, accept: 'text/html,application/json' }, signal: ctrl.signal, redirect: 'follow' });
      if (!res.ok) {
        await res.body?.cancel?.().catch(() => {});
        last = `forza.net answered ${res.status}`;
        continue;
      }
      const text = await readCapped(res, maxBytes);
      if (text !== null) return { text, url };
      last = 'the page was too big';
    } catch (err) {
      last = err.name === 'AbortError' ? 'it timed out' : 'it couldn\'t be reached';
    } finally {
      clearTimeout(timer);
    }
  }
  throw Object.assign(new Error(`Couldn't download the FH6 car list (${last}). Save the page from your browser and import the file instead.`), { status: 502 });
}

/** Never throws. { available, file, cars, count, fetchedAt, source, sourceUpdated, reason } */
export async function loadFh6(file = DEFAULT_FH6_FILE) {
  try {
    const raw = JSON.parse(await fs.readFile(file, 'utf8'));
    const cars = Array.isArray(raw?.cars) ? raw.cars.filter((c) => c && typeof c.name === 'string' && Number.isInteger(c.stockPI)) : [];
    return { available: cars.length > 0, file, cars, count: cars.length, fetchedAt: raw.fetchedAt ?? null, source: raw.source ?? null, sourceUpdated: raw.sourceUpdated ?? null, reason: cars.length ? '' : 'The saved FH6 list has no cars.' };
  } catch (err) {
    return { available: false, file, cars: [], count: 0, fetchedAt: null, source: null, sourceUpdated: null, reason: err.code === 'ENOENT' ? 'Not downloaded yet.' : `Couldn't read ${path.basename(file)}: ${err.message}` };
  }
}

/** Filter choices for the deal screen: car types, countries and decades, with counts. */
export function fh6Facets(cars) {
  const count = (f) => {
    const m = new Map();
    for (const c of cars) { const v = f(c); if (v !== null && v !== '') m.set(v, (m.get(v) ?? 0) + 1); }
    return [...m].sort((a, b) => (typeof a[0] === 'number' ? a[0] - b[0] : String(a[0]).localeCompare(String(b[0])))).map(([value, n]) => ({ value, n }));
  };
  return {
    types: count((c) => c.type),
    countries: count((c) => c.country),
    decades: count((c) => decadeOf(c.year)),
  };
}
export const decadeOf = (year) => (Number.isInteger(year) && year >= 1900 && year < 2100 ? Math.floor(year / 10) * 10 : null);

// ---------- CLI: npm run fh6 ----------

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2);
  const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const out = path.resolve(opt('--out') ?? process.env.GARAGE_FH6 ?? (process.env.GARAGE_DATA ? path.join(path.dirname(process.env.GARAGE_DATA), 'fh6-cars.json') : DEFAULT_FH6_FILE));
  const from = opt('--from');
  try {
    let text;
    let source;
    if (from) {
      text = await fs.readFile(path.resolve(from), 'utf8');
      source = opt('--source') ?? `file: ${path.basename(from)}`;
    } else {
      console.log(`  Fetching ${FH6_URLS[0]} ...`);
      ({ text, url: source } = await fetchFh6Page());
    }
    const data = await saveFh6(text, { file: out, source });
    const why = Object.entries(data.counts.reasons).map(([k, n]) => `${n} ${k}`).join(', ');
    console.log(`  Saved ${data.counts.cars} cars to ${out}`);
    console.log(`  Read ${data.counts.rows} rows, skipped ${data.counts.skipped}${why ? ` (${why})` : ''}.${data.sourceUpdated ? ` The list says "Updated ${data.sourceUpdated}".` : ''}`);
    console.log('  The car list is © Microsoft. It stays on this PC (data/ is git-ignored).');
  } catch (err) {
    console.error(`  ${err.message}`);
    process.exit(1);
  }
}

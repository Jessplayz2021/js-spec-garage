// Talking to JS SPEC // MATSUMI.
//
// Reading: GET /api/runs on the running board, or - when it's down - read its runs.json file.
// That file is only ever opened for reading. Matsumi 1.1+ keeps it in %APPDATA%\JS Spec Matsumi\;
// older versions kept it in their own data/ folder (see resolveMatsumiFile).
//
// Writing: only logRun(), only when the player clicks "Also log this run to Matsumi" for that
// run. It POSTs to Matsumi's own POST /api/runs with its required "x-matsumi: 1" header.
//
// Finding it: Matsumi listens on 4174, or on a free port when something else has 4174. Either
// way it saves the port it really used in %LOCALAPPDATA%\JS Spec Matsumi\port. findMatsumi()
// tries that saved port first (only once Matsumi's GET /api/health says it's Matsumi), then 4174.

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatTime } from './time.mjs';

export const DEFAULT_MATSUMI_URL = 'http://127.0.0.1:4174';
// Before Matsumi 1.1 the board lived in a js-spec-matsumi folder next to this app's folder. Since
// 1.1 that copy is left behind (and goes stale) and the live file is in %APPDATA%. Both are only
// defaults: GARAGE_MATSUMI_RUNS or "matsumiRuns" in garage.local.json always win.
export const LEGACY_MATSUMI_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'js-spec-matsumi', 'data', 'runs.json');

/** Where Matsumi 1.1+ keeps its runs. The same rule as Matsumi's own lib/paths.mjs. */
export function matsumiAppDataFile(env = process.env, home = os.homedir()) {
  return path.join(env.APPDATA || path.join(home, '.config'), 'JS Spec Matsumi', 'runs.json');
}

/** The default runs files, best first: Matsumi's %APPDATA% file, then the old sibling folder. */
export const defaultMatsumiFiles = (env = process.env, home = os.homedir()) => [matsumiAppDataFile(env, home), LEGACY_MATSUMI_FILE];

const isFile = (p) => fs.stat(p).then((s) => s.isFile(), () => false);

/**
 * Which runs file to read when Matsumi isn't running: GARAGE_MATSUMI_RUNS, then garage.local.json's
 * matsumiRuns, then the first default that exists (the %APPDATA% file before the old sibling copy).
 * With no default on disk it names the %APPDATA% one, which is where Matsumi will create it.
 * Only looks; never creates or writes anything. Returns { file, from: 'env' | 'local' | 'default' }.
 */
export async function resolveMatsumiFile({ env = process.env, local = {}, candidates = defaultMatsumiFiles(env) } = {}) {
  if (env.GARAGE_MATSUMI_RUNS !== undefined) return { file: env.GARAGE_MATSUMI_RUNS, from: 'env' };
  if (local.matsumiRuns !== undefined) return { file: local.matsumiRuns, from: 'local' };
  for (const file of candidates) if (await isFile(file)) return { file, from: 'default' };
  return { file: candidates[0] ?? null, from: 'default' };
}

// What to tell the player when Matsumi isn't up. It starts from the hub now (START-ALL, or the
// tile's Start button), not from a batch file of its own.
export const MATSUMI_START_HINT = 'Start it from the JS Spec hub';
// What Matsumi's GET /api/health answers: { ok: true, app: 'js-spec-matsumi' } (Matsumi 1.1+,
// the same versions that save a port file).
export const MATSUMI_APP_ID = 'js-spec-matsumi';

/**
 * Where Matsumi saves the port it's on: %LOCALAPPDATA%\JS Spec Matsumi\port. The same rule as
 * Matsumi's own appDirs(): LOCALAPPDATA, else APPDATA, else ~/.config.
 */
export function matsumiPortFile(env = process.env, home = os.homedir()) {
  return path.join(env.LOCALAPPDATA || env.APPDATA || path.join(home, '.config'), 'JS Spec Matsumi', 'port');
}

/**
 * The port file is untrusted: only a plain whole number from 1024 to 65535 is accepted (Matsumi
 * writes String(port), so no sign, no decimals, no leading zero, no host). Anything else is null.
 */
export function parseSavedPort(text) {
  if (typeof text !== 'string') return null;
  const t = text.trim();
  if (!/^[1-9][0-9]{3,4}$/.test(t)) return null;
  const port = Number(t);
  return port >= 1024 && port <= 65535 ? port : null;
}

const PORT_FILE_MAX_BYTES = 64;

/** The saved port, or null when the file is missing, too big, not a file or not a valid port. Never throws. */
export async function readSavedPort(file = matsumiPortFile()) {
  if (!file) return null;
  try {
    const info = await fs.stat(file);
    if (!info.isFile() || info.size > PORT_FILE_MAX_BYTES) return null;
    return parseSavedPort(await fs.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

/** Does the app at `origin` say it's Matsumi? GET /api/health, no redirects followed. Never throws. */
export async function isMatsumiAt(origin, { fetchImpl = fetch, timeoutMs = 800 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`${origin}/api/health`, { headers: { accept: 'application/json' }, redirect: 'manual', signal: ctrl.signal });
    if (!res.ok) return false;
    const body = await res.json();
    return body?.app === MATSUMI_APP_ID;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Where Matsumi is right now: { url, from: 'port file' | 'default' }. The saved port is used only
 * when it's valid and the app answering on 127.0.0.1 there says it's Matsumi; the file can never
 * name a host. Otherwise it's `fallback` (4174), as before. Never throws.
 */
export async function findMatsumi({ portFile = matsumiPortFile(), fallback = DEFAULT_MATSUMI_URL, fetchImpl = fetch, timeoutMs = 800 } = {}) {
  const port = await readSavedPort(portFile);
  if (port !== null) {
    const url = `http://127.0.0.1:${port}`;
    if (await isMatsumiAt(url, { fetchImpl, timeoutMs })) return { url, from: 'port file' };
  }
  return { url: fallback, from: 'default' };
}

/**
 * Garage's Matsumi address, as an async function. A URL you set yourself (GARAGE_MATSUMI_URL or
 * matsumiUrl in garage.local.json) is always used as it is. Without one, findMatsumi() looks
 * again each time, so Matsumi moving port, or starting after Garage, needs no restart.
 */
export function matsumiLocator({ configured = null, ...opts } = {}) {
  if (configured) return async () => configured;
  return async () => (await findMatsumi(opts)).url;
}

const MAX_BYTES = 20 * 1024 * 1024;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** Matsumi must be on this PC. Anything else is refused so the server can't be pointed elsewhere. */
export function checkMatsumiUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`GARAGE_MATSUMI_URL isn't a URL: ${raw}`);
  }
  if (url.protocol !== 'http:' || !LOOPBACK.has(url.hostname)) throw new Error('GARAGE_MATSUMI_URL must be http://127.0.0.1:<port> (Matsumi only runs locally).');
  return url.origin;
}

const runsOf = (parsed) => (Array.isArray(parsed) ? parsed : Array.isArray(parsed?.runs) ? parsed.runs : null);

async function fetchJson(url, { timeoutMs, ...init }) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    const body = await res.json().catch(() => ({}));
    return { res, body };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Never throws. { available, source: 'api' | 'file' | null, runs, reason }. Only reads `file`
 * (the runs file from resolveMatsumiFile) when the API doesn't answer; no file, no fallback.
 * The API's reply is { runs, settings, dataFile }: only `runs` is used, other keys are ignored.
 */
export async function loadBoard({ url = DEFAULT_MATSUMI_URL, file = null, timeoutMs = 1500 } = {}) {
  let apiReason = '';
  if (url) {
    try {
      const { res, body } = await fetchJson(`${url}/api/runs`, { timeoutMs, headers: { accept: 'application/json' } });
      const runs = runsOf(body);
      if (res.ok && runs) return { available: true, source: 'api', runs, reason: '' };
      apiReason = `Matsumi answered ${res.status}`;
    } catch {
      apiReason = 'Matsumi isn\'t running';
    }
  }
  if (file) {
    try {
      const info = await fs.stat(file);
      if (!info.isFile()) throw Object.assign(new Error('not a file'), { code: 'ENOTFILE' });
      if (info.size > MAX_BYTES) throw Object.assign(new Error('too big'), { code: 'E2BIG' });
      const runs = runsOf(JSON.parse(await fs.readFile(file, 'utf8')));
      if (runs) return { available: true, source: 'file', runs, reason: apiReason ? `${apiReason}, so the board was read from its file.` : '' };
      return { available: false, source: null, runs: [], reason: 'The Matsumi runs file has no runs list.' };
    } catch (err) {
      const why = err.code === 'ENOENT' ? 'no runs file found' : err instanceof SyntaxError ? 'the runs file isn\'t valid JSON' : `couldn't read the runs file (${err.code ?? 'error'})`;
      return { available: false, source: null, runs: [], reason: `${apiReason || 'No Matsumi URL'} and ${why}.` };
    }
  }
  return { available: false, source: null, runs: [], reason: apiReason || 'No Matsumi board configured.' };
}

/** The exact body Garage sends to Matsumi's POST /api/runs for a finished draft. */
export function matsumiRunFor(draft) {
  const b = draft.build;
  const p = draft.prediction;
  const parts = b.parts.map((x) => `${x.categoryLabel}: ${x.label}`).join(', ') || 'stock';
  return {
    car: draft.car.car,
    pi: b.pi,
    time: formatTime(draft.result.realMs),
    class: b.piClass,
    drivetrain: b.drivetrain,
    status: `JS Garage draft${draft.game === 'respec' ? ' / re-spec' : ''}${b.js ? ' / JS Spec' : ''}`,
    notes: `Garage ${draft.mode === 'daily' ? `daily ${draft.date}` : 'free draft'}${draft.game === 'respec' ? `, re-spec of the ${draft.car.currentClass} ${draft.car.currentPi} build (${formatTime(draft.car.realMs)})` : draft.game === 'stock' ? ', from stock' : ''}: predicted ${formatTime(p.ms)} ±${(p.bandMs / 1000).toFixed(1)}s. ${b.credits.toLocaleString('en-GB')}/${draft.budget.toLocaleString('en-GB')} CR. ${parts}.`.slice(0, 600),
    date: draft.result.date,
  };
}

/** POST one run to Matsumi. Throws an error with a plain message when it can't. */
export async function logRun(draft, { url = DEFAULT_MATSUMI_URL, timeoutMs = 4000 } = {}) {
  const body = matsumiRunFor(draft);
  let res;
  let data;
  try {
    ({ res, body: data } = await fetchJson(`${url}/api/runs`, {
      timeoutMs,
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-matsumi': '1' },
      body: JSON.stringify(body),
    }));
  } catch {
    throw Object.assign(new Error(`Matsumi isn't running at ${url}. ${MATSUMI_START_HINT}, then try again.`), { status: 502 });
  }
  if (!res.ok) throw Object.assign(new Error(`Matsumi said no: ${data?.error ?? `HTTP ${res.status}`}`), { status: 502 });
  return { run: data.run ?? null, sent: body };
}

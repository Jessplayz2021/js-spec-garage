// JS SPEC // GARAGE DRAFT - local car-building draft game server. Plain Node, no dependencies.
//   node server.mjs        then open http://127.0.0.1:4185

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Store } from './lib/store.mjs';
import { boardCars, carKey } from './lib/cars.mjs';
import { deal, computeBuild, limitsOf } from './lib/garage.mjs';
import { fitModel, predict, placement, curvePoints, bandAt } from './lib/model.mjs';
import { scoreRun, streaks, earnedAchievements, summary } from './lib/achievements.mjs';
import { dailySeed, randomSeed, isSeed, isDate, localDate } from './lib/rng.mjs';
import { parseTime } from './lib/time.mjs';
import { loadBoard, logRun, checkMatsumiUrl, DEFAULT_MATSUMI_URL, DEFAULT_MATSUMI_FILE } from './lib/matsumi.mjs';
import { loadTuneLib, tuneSheet, DEFAULT_TUNE_LIB, DEFAULT_TUNE_URL } from './lib/tunebridge.mjs';
import { loadRemote, remoteGate, remoteBanner, PRIVATE_MESSAGE, REMOTE_OFF } from './lib/remote.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const MAX_BODY = 256 * 1024;
const HOST = '127.0.0.1'; // never anything else
const APP = 'js-spec-garage';

// Only these files are served - nothing else on disk is reachable.
const JS = 'text/javascript; charset=utf-8';
const STATIC = {
  '/': ['public/index.html', 'text/html; charset=utf-8'],
  '/index.html': ['public/index.html', 'text/html; charset=utf-8'],
  '/app.css': ['public/app.css', 'text/css; charset=utf-8'],
  '/app.js': ['public/app.js', JS],
  '/favicon.svg': ['public/favicon.svg', 'image/svg+xml'],
  '/lib/garage.mjs': ['lib/garage.mjs', JS],
  '/lib/classes.mjs': ['lib/classes.mjs', JS],
  '/lib/rng.mjs': ['lib/rng.mjs', JS],
  '/lib/time.mjs': ['lib/time.mjs', JS],
  '/lib/achievements.mjs': ['lib/achievements.mjs', JS],
};

const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);
const fail = (msg, status = 400) => Object.assign(new Error(msg), { status });

function send(res, status, body, type = 'application/json; charset=utf-8', extra = {}) {
  const payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...SECURITY_HEADERS, ...extra });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on('data', (c) => {
      if (tooBig) return; // keep draining so the 413 reply still reaches the client
      size += c.length;
      if (size > MAX_BODY) {
        tooBig = true;
        chunks.length = 0;
        reject(fail('That request is too big (256 KB max).', 413));
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const buf = await readBody(req);
  try {
    const v = JSON.parse(buf.toString('utf8') || '{}');
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error();
    return v;
  } catch {
    throw fail('Request body was not valid JSON.');
  }
}

/**
 * The Matsumi board, its car sheets and the fitted model, cached for a few seconds.
 * `loader` returns { available, source, runs, reason } (see lib/matsumi.mjs).
 */
export function createBoard(loader, { ttlMs = 15_000 } = {}) {
  let cached = null;
  let at = 0;
  let key = '';
  return {
    async get({ fresh = false } = {}) {
      if (cached && !fresh && Date.now() - at < ttlMs) return cached;
      const b = await loader();
      at = Date.now();
      const k = JSON.stringify(b.runs ?? []);
      if (cached && k === key && b.available === cached.available) {
        cached = { ...cached, source: b.source, reason: b.reason };
        return cached;
      }
      key = k;
      let model = null;
      let modelError = '';
      const cars = b.available ? boardCars(b.runs) : [];
      if (b.available) {
        try {
          model = fitModel(b.runs);
        } catch (err) {
          modelError = err.message;
        }
      }
      cached = { ...b, cars, model, modelError };
      return cached;
    },
  };
}

export function createServer({
  store,
  board,
  tune = () => loadTuneLib(DEFAULT_TUNE_LIB),
  matsumiUrl = DEFAULT_MATSUMI_URL,
  tuneUrl = DEFAULT_TUNE_URL,
  today = () => localDate(),
  guardHost = true,
  remote = REMOTE_OFF,
}) {
  let tuneCache = null;
  const getTune = async () => (tuneCache ??= await tune());

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://local');
      const port = server.address()?.port;

      // DNS-rebinding guard: a random website can't pretend to be 127.0.0.1. The one extra name
      // allowed is this PC's tailnet name, and only for the logins in remote.json.
      if (guardHost) {
        const host = String(req.headers.host ?? '');
        const name = host.replace(/:\d+$/, '');
        const loopbackOk = LOOPBACK.has(name) && host === `${name}:${port}`;
        const gate = remoteGate({ loopbackOk, headers: req.headers, port, remote });
        if (gate.status === 403) return send(res, 403, PRIVATE_MESSAGE, 'text/plain; charset=utf-8');
        if (!gate.ok) return send(res, 421, { error: 'Unknown host.' });
      }

      if (url.pathname === '/health' && req.method === 'GET') return send(res, 200, { ok: true, app: APP });
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);

      const entry = STATIC[url.pathname];
      if (!entry || (req.method !== 'GET' && req.method !== 'HEAD')) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
      const body = await fs.readFile(path.join(ROOT, entry[0]));
      return send(res, 200, req.method === 'HEAD' ? '' : body, entry[1]);
    } catch (err) {
      const status = err.status ?? 500;
      if (status === 500) console.error(err);
      if (!res.headersSent) send(res, status, { error: status === 500 ? 'Something broke on the server - check the terminal.' : err.message });
    }
  });

  async function needBoard() {
    const b = await board.get();
    if (!b.available) throw fail(`No Matsumi board to draft from: ${b.reason}`, 503);
    if (!b.model) throw fail(b.modelError || 'The prediction model could not be fitted.', 409);
    return b;
  }

  function dealFor(b, mode, seed, date) {
    return deal(b.cars, seed, { mode, date });
  }

  function dailyPlayed(date) {
    return store.drafts.find((d) => d.mode === 'daily' && d.date === date) ?? null;
  }

  async function api(req, res, url) {
    const { method } = req;
    const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]

    // Writes need our custom header. Browsers won't send it cross-site without a CORS
    // preflight, which this server never approves - so other sites can't touch your garage.
    if (method !== 'GET' && method !== 'HEAD' && req.headers['x-garage'] !== '1') return send(res, 403, { error: 'Missing app header.' });

    // ---- status / summary ----
    if (parts[1] === 'status' && parts.length === 2 && method === 'GET') {
      const b = await board.get({ fresh: url.searchParams.get('fresh') === '1' });
      const t = await getTune();
      const d = today();
      return send(res, 200, {
        app: APP,
        today: d,
        board: { available: b.available, source: b.source, reason: b.reason, runs: b.runs?.length ?? 0, cars: b.cars.length, modelError: b.modelError },
        tune: { available: t.available, reason: t.reason, url: tuneUrl },
        matsumiUrl,
        settings: store.settings,
        dailyPlayed: dailyPlayed(d)?.id ?? null,
        summary: summary(store.drafts),
        unlocked: store.unlocked,
      });
    }
    if (parts[1] === 'summary' && parts.length === 2 && method === 'GET') {
      return send(res, 200, summary(store.drafts));
    }

    // ---- model ----
    if (parts[1] === 'model' && parts.length === 2 && method === 'GET') {
      const b = await needBoard();
      const curve = curvePoints(b.model).map((p) => ({ ...p, band: Number(bandAt(b.model, p.pi).toFixed(3)) }));
      return send(res, 200, { model: b.model, curve, source: b.source });
    }

    // ---- deal ----
    if (parts[1] === 'deal' && parts.length === 2 && method === 'GET') {
      const b = await needBoard();
      const mode = url.searchParams.get('mode') === 'daily' ? 'daily' : 'free';
      if (mode === 'daily') {
        const date = today();
        return send(res, 200, { deal: dealFor(b, 'daily', dailySeed(date), date), played: dailyPlayed(date)?.id ?? null });
      }
      const given = url.searchParams.get('seed');
      const seed = given === null ? randomSeed() : Number(given);
      if (!isSeed(seed)) throw fail('Seed must be a whole number from 0 to 4294967295.');
      return send(res, 200, { deal: dealFor(b, 'free', seed, null), played: null });
    }

    // ---- settings ----
    if (parts[1] === 'settings' && parts.length === 2) {
      if (method === 'GET') return send(res, 200, { settings: store.settings });
      if (method === 'PUT') return send(res, 200, { settings: await store.updateSettings(await readJson(req)) });
    }

    // ---- drafts ----
    if (parts[1] === 'drafts' && parts.length === 2) {
      if (method === 'GET') {
        return send(res, 200, { drafts: store.drafts.slice().reverse(), summary: summary(store.drafts), unlocked: store.unlocked });
      }
      if (method === 'POST') {
        const input = await readJson(req);
        const b = await needBoard();
        const mode = input.mode === 'daily' ? 'daily' : 'free';
        let seed;
        let date = null;
        if (mode === 'daily') {
          date = input.date;
          if (!isDate(date) || date > today()) throw fail('A daily draft needs a valid date that isn\'t in the future.');
          if (dailyPlayed(date)) throw fail('You\'ve already played the daily draft for that date.', 409);
          seed = dailySeed(date);
        } else {
          seed = Number(input.seed);
          if (!isSeed(seed)) throw fail('Seed must be a whole number from 0 to 4294967295.');
        }
        const d = dealFor(b, mode, seed, date);
        const car = d.hand.find((c) => c.key === carKey(input.car));
        if (!car) throw fail('That car isn\'t in this deal (your Matsumi board may have changed). Deal again.', 409);
        const build = computeBuild(car, input.choices, limitsOf(d));
        if (build.overBudget) throw fail(`That build is ${build.overBudget.toLocaleString('en-GB')} CR over the budget.`);
        if (build.overPi) throw fail(`That build is ${build.overPi} PI over the ${build.capPi} cap.`);
        if (!build.ok) throw fail('That build isn\'t valid.');
        const prediction = predict(b.model, build);
        const draft = {
          id: randomUUID(),
          mode,
          seed,
          date: date ?? today(),
          createdAt: new Date().toISOString(),
          cap: d.cap,
          budget: d.budget,
          handSize: d.hand.length,
          car,
          choices: build.choices,
          build,
          prediction,
          placement: placement(b.runs, prediction.ms, build.piClass),
          result: null,
          matsumi: null,
        };
        return send(res, 201, { draft: await store.addDraft(draft) });
      }
    }

    if (parts[1] === 'drafts' && parts.length >= 3) {
      const id = decodeURIComponent(parts[2]);
      if (parts.length === 3) {
        if (method === 'GET') {
          const d = store.get(id);
          return d ? send(res, 200, { draft: d }) : send(res, 404, { error: 'That draft no longer exists.' });
        }
        if (method === 'DELETE') return send(res, 200, { draft: await store.removeDraft(id) });
      }

      if (parts.length === 4 && parts[3] === 'tune' && method === 'GET') {
        const d = store.get(id);
        if (!d) return send(res, 404, { error: 'That draft no longer exists.' });
        const t = await getTune();
        if (!t.available) return send(res, 200, { available: false, reason: t.reason, tuneUrl });
        try {
          return send(res, 200, { available: true, sheet: tuneSheet(t.lib, d), tuneUrl });
        } catch (err) {
          return send(res, 200, { available: false, reason: `Tune couldn't work this car out: ${err.message}`, tuneUrl });
        }
      }

      if (parts.length === 4 && parts[3] === 'result' && method === 'POST') {
        const input = await readJson(req);
        const realMs = parseTime(input.time);
        if (!Number.isFinite(realMs) || realMs < 30_000 || realMs > 30 * 60_000) throw fail('Time needs to look like 2:19.990 (between 0:30 and 30:00).');
        const b = await board.get();
        const out = await store.updateDraft(id, (d, data) => {
          if (d.result) throw fail('That draft already has a real time.', 409);
          const score = scoreRun({ predictedMs: d.prediction.ms, bandMs: d.prediction.bandMs, realMs, js: d.build.js, budgetLeftFrac: (d.budget - d.build.credits) / d.budget });
          const priorResults = data.drafts.filter((x) => x.result).length;
          const at = new Date().toISOString();
          d.result = { at, date: today(), realMs, ...score };
          const streak = streaks(data.drafts).current;
          const runs = b.available ? b.runs : [];
          const place = placement(runs, realMs, d.build.piClass);
          d.result.placement = place;
          d.result.streak = streak;
          const earned = earnedAchievements({ draft: d, score, realMs, board: { recordMs: place.recordMs, classBestMs: place.classBestMs }, streak, priorResults });
          d.result.achievements = earned;
          const fresh = [];
          for (const a of earned) {
            const prev = data.unlocked[a];
            if (!prev) fresh.push(a);
            data.unlocked[a] = { first: prev?.first ?? at, draftId: prev?.draftId ?? d.id, count: (prev?.count ?? 0) + 1 };
          }
          d.result.fresh = fresh;
          return { draft: structuredClone(d), fresh, streak };
        });
        return send(res, 200, { ...out, summary: summary(store.drafts) });
      }

      if (parts.length === 4 && parts[3] === 'matsumi' && method === 'POST') {
        const d = store.get(id);
        if (!d) return send(res, 404, { error: 'That draft no longer exists.' });
        if (!store.settings.matsumiLogging) throw fail('Matsumi logging is switched off. Turn it on in Settings first.', 409);
        if (!d.result) throw fail('Log your real time first.', 409);
        if (d.matsumi) throw fail('This run is already on your Matsumi board.', 409);
        const { run, sent } = await logRun(d, { url: matsumiUrl });
        const updated = await store.updateDraft(id, (x) => {
          x.matsumi = { at: new Date().toISOString(), runId: run?.id ?? null };
          return structuredClone(x);
        });
        await board.get({ fresh: true }).catch(() => {});
        return send(res, 201, { draft: updated, sent });
      }
    }

    return send(res, 404, { error: 'No such API route.' });
  }

  return server;
}

// ---------- run directly ----------

/**
 * Your own paths, kept out of git: garage.local.json next to server.mjs (GARAGE_LOCAL points
 * somewhere else). Optional keys: matsumiUrl, matsumiRuns, tuneLib, tuneUrl. Relative paths are
 * relative to this folder. Environment variables win over the file; the file wins over defaults.
 */
export async function loadLocalSettings(file = process.env.GARAGE_LOCAL ?? path.join(ROOT, 'garage.local.json')) {
  let raw;
  try {
    raw = JSON.parse((await fs.readFile(file, 'utf8')).replace(/^﻿/, ''));
  } catch (err) {
    if (err.code === 'ENOENT') return { settings: {}, file, problem: '' };
    return { settings: {}, file, problem: `${file} was ignored: ${err.message}` };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { settings: {}, file, problem: `${file} was ignored: it must be a JSON object.` };
  const settings = {};
  for (const key of ['matsumiUrl', 'matsumiRuns', 'tuneLib', 'tuneUrl']) {
    if (typeof raw[key] !== 'string' || !raw[key].trim()) continue;
    settings[key] = key.endsWith('Url') ? raw[key].trim() : path.resolve(ROOT, raw[key].trim());
  }
  return { settings, file, problem: '' };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const PORT = Number(process.env.PORT ?? 4185);
  const local = await loadLocalSettings();
  if (local.problem) console.warn(`  ${local.problem}`);
  const mine = local.settings;
  const dataFile = process.env.GARAGE_DATA ?? path.join(ROOT, 'data', 'garage.json');
  const matsumiUrl = checkMatsumiUrl(process.env.GARAGE_MATSUMI_URL ?? mine.matsumiUrl ?? DEFAULT_MATSUMI_URL);
  const matsumiFile = process.env.GARAGE_MATSUMI_RUNS ?? mine.matsumiRuns ?? DEFAULT_MATSUMI_FILE;
  const tuneLib = process.env.GARAGE_TUNE_LIB ?? mine.tuneLib ?? DEFAULT_TUNE_LIB;
  const tuneUrl = process.env.GARAGE_TUNE_URL ?? mine.tuneUrl ?? DEFAULT_TUNE_URL;
  const store = await new Store(dataFile).load();
  const board = createBoard(() => loadBoard({ url: matsumiUrl, file: matsumiFile }));
  const first = await board.get();
  const tune = await loadTuneLib(tuneLib);

  const remote = loadRemote();
  const server = createServer({ store, board, tune: async () => tune, matsumiUrl, tuneUrl, remote });
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') console.error(`\n  Port ${PORT} is busy - Garage is probably already running. Try http://127.0.0.1:${PORT}\n`);
    else console.error(err);
    process.exit(1);
  });
  server.listen(PORT, HOST, () => {
    console.log(`\n  JS SPEC // GARAGE DRAFT`);
    console.log(`  Game:        http://127.0.0.1:${PORT}`);
    console.log(`  Data file:   ${store.file}  (${store.drafts.length} drafts)`);
    if (Object.keys(mine).length) console.log(`  Local:       ${local.file}`);
    console.log(`  ${remoteBanner(PORT, remote)}`);
    console.log(`  Matsumi:     ${first.available ? `${first.runs.length} runs from ${first.source === 'api' ? matsumiUrl : matsumiFile} (read-only)` : first.reason}`);
    if (first.available && first.model) console.log(`  Model:       ${first.model.n} runs, leave-one-out error ±${first.model.metrics.looMae.toFixed(2)}s (mean)`);
    console.log(`  Tune:        ${tune.available ? tune.file : `${tune.reason} (${tuneLib})`}`);
    console.log(`  Ctrl+C to stop.\n`);
  });
}

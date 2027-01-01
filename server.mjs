// JS SPEC // GARAGE DRAFT - local car-building draft game server. Plain Node, no dependencies.
//   node server.mjs        then open http://127.0.0.1:4185

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Store, live } from './lib/store.mjs';
import { boardCars, carKey } from './lib/cars.mjs';
import { deal, dealRespec, computeBuild, limitsFor, lockProblem } from './lib/garage.mjs';
import { fitModel, predict, predictRespec, placement, curvePoints, bandAt } from './lib/model.mjs';
import { stockPool, classWeights } from './lib/stockpool.mjs';
import { specKey } from './lib/stockspecs.mjs';
import { loadFh6, saveFh6, fetchFh6Page, fh6Facets, guessDrivetrain, DEFAULT_FH6_FILE } from './lib/fh6.mjs';
import { scoreRun, streaks, earnedAchievements, summary, callRecord } from './lib/achievements.mjs';
import { dailySeed, randomSeed, isSeed, isDate, localDate, hashString } from './lib/rng.mjs';
import { parseTime } from './lib/time.mjs';
import { loadBoard, logRun, checkMatsumiUrl, resolveMatsumiFile, matsumiLocator, DEFAULT_MATSUMI_URL } from './lib/matsumi.mjs';
import { loadTuneLib, tuneSheet, tuneInputFor, DEFAULT_TUNE_LIB, DEFAULT_TUNE_URL } from './lib/tunebridge.mjs';
import { loadRemote, remoteGate, remoteBanner, PRIVATE_MESSAGE, REMOTE_OFF } from './lib/remote.mjs';
import { Capture } from './lib/capture.mjs';
import { readBadge } from './lib/badges.mjs';
import { validateRealPi, makeRealPi, makePair, realPiState, applyRealPi, draftWithRealPi, draftAtLockIn, telemetryOffer, pairsByCar, REAL_PI_SOURCES, TELEMETRY_WINDOW_MS } from './lib/realpi.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const MAX_BODY = 256 * 1024;
const MAX_IMPORT = 8 * 1024 * 1024; // a saved FH6 page, imported from the browser
const HOST = '127.0.0.1'; // never anything else
const APP = 'js-spec-garage';

// Only these files are served - nothing else on disk is reachable.
const JS = 'text/javascript; charset=utf-8';
const STATIC = {
  '/': ['public/index.html', 'text/html; charset=utf-8'],
  '/index.html': ['public/index.html', 'text/html; charset=utf-8'],
  '/app.css': ['public/app.css', 'text/css; charset=utf-8'],
  '/menu.css': ['public/menu.css', 'text/css; charset=utf-8'],
  '/pages.css': ['public/pages.css', 'text/css; charset=utf-8'],
  '/app.js': ['public/app.js', JS],
  '/cars/z-tune.png': ['public/cars/z-tune.png', 'image/png'],
  '/cars/m-spec.png': ['public/cars/m-spec.png', 'image/png'],
  '/fonts/saira-600.woff2': ['public/fonts/saira-600.woff2', 'font/woff2'],
  '/fonts/saira-800.woff2': ['public/fonts/saira-800.woff2', 'font/woff2'],
  '/fonts/OFL.txt': ['public/fonts/OFL.txt', 'text/plain; charset=utf-8'],
  '/favicon.svg': ['public/favicon.svg', 'image/svg+xml'],
  '/lib/garage.mjs': ['lib/garage.mjs', JS],
  '/lib/classes.mjs': ['lib/classes.mjs', JS],
  '/lib/rng.mjs': ['lib/rng.mjs', JS],
  '/lib/time.mjs': ['lib/time.mjs', JS],
  '/lib/achievements.mjs': ['lib/achievements.mjs', JS],
  '/lib/stockspecs.mjs': ['lib/stockspecs.mjs', JS],
  '/lib/links.mjs': ['lib/links.mjs', JS],
  '/lib/realpi.mjs': ['lib/realpi.mjs', JS],
  '/lib/verified.mjs': ['lib/verified.mjs', JS],
  '/lib/brands.mjs': ['lib/brands.mjs', JS],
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

function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on('data', (c) => {
      if (tooBig) return; // keep draining so the 413 reply still reaches the client
      size += c.length;
      if (size > limit) {
        tooBig = true;
        chunks.length = 0;
        reject(fail(`That request is too big (${Math.round(limit / 1024)} KB max).`, 413));
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req, limit) {
  const buf = await readBody(req, limit);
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
 * `loader` returns { available, source, runs, reason[, file] } (see lib/matsumi.mjs).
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
        cached = { ...cached, source: b.source, reason: b.reason, file: b.file };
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
  fh6File = DEFAULT_FH6_FILE,
  fh6Fetch = globalThis.fetch,
  capture = null,
  badgeDir = null,
}) {
  // A fixed URL, or an async function that finds Matsumi each time (matsumiLocator).
  const matsumiAt = typeof matsumiUrl === 'function' ? matsumiUrl : async () => matsumiUrl;
  let tuneCache = null;
  const getTune = async () => (tuneCache ??= await tune());
  // Drafts whose run is on its way to Matsumi right now: a double click (or two tabs) must not
  // send it twice while the first request is still out.
  const loggingNow = new Set();
  let fh6Cache = null;
  const getFh6 = async () => (fh6Cache ??= await loadFh6(fh6File));
  const fh6Meta = async () => {
    const f = await getFh6();
    return { available: f.available, count: f.count, fetchedAt: f.fetchedAt, source: f.source, sourceUpdated: f.sourceUpdated, reason: f.reason };
  };

  const server = http.createServer(async (req, res) => {
    try {
      // IDM #117: only origin-form targets ("/path"). An absolute-form one ("GET http://evil.example/
      // HTTP/1.1") or "*" names no page of this app's, whatever the Host header says; nor does one
      // that starts "//" (or "/\"), which a URL parser reads as another host ("//evil.example/api/x").
      if (typeof req.url !== 'string' || !req.url.startsWith('/') || req.url.startsWith('//')) return send(res, 421, { error: 'Unknown host.' });
      const url = new URL(req.url, 'http://local');
      if (url.host !== 'local') return send(res, 421, { error: 'Unknown host.' });
      const port = server.address()?.port;
      let remoteReq = false; // came in over the tailnet (the phone), not from this PC

      // DNS-rebinding guard: a random website can't pretend to be 127.0.0.1. The one extra name
      // allowed is this PC's tailnet name, and only for the logins in remote.json.
      if (guardHost) {
        const host = String(req.headers.host ?? '');
        const name = host.replace(/:\d+$/, '');
        const loopbackOk = LOOPBACK.has(name) && host === `${name}:${port}`;
        const gate = remoteGate({ loopbackOk, headers: req.headers, port, remote });
        if (gate.status === 403) return send(res, 403, PRIVATE_MESSAGE, 'text/plain; charset=utf-8');
        if (!gate.ok) return send(res, 421, { error: 'Unknown host.' });
        remoteReq = !!gate.remote;
      }

      if (url.pathname === '/health' && req.method === 'GET') return send(res, 200, { ok: true, app: APP });
      if (url.pathname.startsWith('/api/')) return await api(req, res, url, remoteReq);

      // Your own badge pictures (#239). No picture is a normal answer, not an error.
      const badge = /^\/badges\/([a-z-]{1,30})\.png$/.exec(url.pathname);
      if (badge && req.method === 'GET') {
        const png = await readBadge(badgeDir, badge[1]);
        return png ? send(res, 200, png, 'image/png') : send(res, 204, '');
      }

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

  /** Deal options from a query string or a request body: the game and the From-stock extras. */
  function dealOptions(get) {
    const game = get('game') === 'stock' ? 'stock' : 'respec';
    const str = (k) => String(get(k) ?? '').trim().slice(0, 80);
    const decade = Number(get('decade'));
    const opts = {
      includeBoard: ['1', 'true', true].includes(get('board')),
      type: str('type'),
      country: str('country'),
      decade: get('decade') && Number.isInteger(decade) && decade >= 1900 && decade < 2100 && decade % 10 === 0 ? decade : '',
    };
    return { game, opts: game === 'stock' ? opts : {} };
  }

  /**
   * The dealt card a request is about, dealt again on the server from { mode, game, seed, date,
   * opts, car }, so nothing the page says about the car (its PI, its parts) is taken on trust.
   * `lockIn` also refuses a daily that has already been played.
   */
  async function cardFromInput(input, { lockIn = false } = {}) {
    const b = await needBoard();
    const mode = input.mode === 'daily' ? 'daily' : 'free';
    const { game, opts } = dealOptions((k) => (k === 'game' ? input.game : input.opts?.[k]));
    let seed;
    let date = null;
    if (mode === 'daily') {
      date = input.date;
      if (!isDate(date) || date > today()) throw fail('A daily draft needs a valid date that isn\'t in the future.');
      if (lockIn && dailyPlayed(date, game)) throw fail('You\'ve already played that daily draft.', 409);
      seed = seedForDaily(date, game);
    } else {
      seed = Number(input.seed);
      if (!isSeed(seed)) throw fail('Seed must be a whole number from 0 to 4294967295.');
    }
    let d;
    try {
      d = await dealFor(b, { mode, game, seed, date, opts });
    } catch (err) {
      throw err.code === 'no-stock-cars' ? fail('That deal no longer works with your stock specs. Deal again.', 409) : err;
    }
    const car = d.hand.find((c) => c.key === carKey(input.car));
    if (!car) throw fail('That car isn\'t in this deal (your Matsumi board or stock specs may have changed). Deal again.', 409);
    if (car.needsSpecs) throw fail(`Fill in the stock specs for the ${car.car} first.`, 409);
    return { b, d, car, mode, game, seed, date, opts, limits: limitsFor(d, car) };
  }

  // ---- the game's own PI for a build (js-spec-idm#90) ----

  const clock = () => (capture ? capture.now() : Date.now());
  /** "Use the game's PI (803)": a recent Data Out sighting of this car near this class, or null. */
  const offerFor = (carName, cls) => (capture ? telemetryOffer(capture.recorder.sightings(), { car: carName, cls, now: clock() }) : null);

  /**
   * Check a real PI from a request and make its record and pair. A telemetry reading must still be
   * on offer (seen in the last 10 minutes, this car, a matching class) with exactly that PI.
   */
  function readRealPi(input, { car, choices, game, build, draftId = null }) {
    const v = validateRealPi(input);
    if (!v.ok) throw fail(v.error);
    const source = input.source === undefined ? 'manual' : input.source;
    if (!REAL_PI_SOURCES.includes(source)) throw fail('source is manual or telemetry.');
    if (source === 'telemetry') {
      const offer = offerFor(car.car, build.piClass);
      if (!offer || offer.pi !== v.pi) throw fail(`Data Out hasn't seen the ${car.car} at ${v.pi} PI in the last ${TELEMETRY_WINDOW_MS / 60_000} minutes. Type the number in instead.`, 409);
    }
    const at = new Date(clock()).toISOString();
    const pairId = randomUUID();
    const record = makeRealPi({ car, choices, pi: v.pi, source, at, predictedPi: build.pi, pairId });
    if (draftId) record.draftId = draftId;
    return { record, pair: makePair({ id: pairId, car, choices, game, rec: record, draftId }) };
  }

  /** Each game has its own daily seed, so the two dailies aren't the same shuffle. */
  const seedForDaily = (date, game) => (game === 'respec' ? hashString(`js-spec-garage:daily:respec:${date}`) : dailySeed(date));

  async function dealFor(b, { mode, game, seed, date, opts }) {
    if (game === 'respec') return dealRespec(b.cars, seed, { mode, date });
    const fh6 = await getFh6();
    const pool = stockPool({ fh6: fh6.cars, specs: store.stockSpecs, board: b.cars, includeBoard: opts.includeBoard, filters: opts });
    return { ...deal(pool, seed, { mode, date, classWeights: classWeights(b.cars) }), opts };
  }

  // Drafts saved before re-spec existed have no game ("classic"); they don't count against either daily.
  // A binned daily is still in the file (binned: true) and still counts: one go each per day.
  function dailyPlayed(date, game) {
    return store.allDrafts.find((d) => d.mode === 'daily' && d.date === date && d.game === game) ?? null;
  }
  /** Today's dailies, for the page and the hub: { respec: id | null, stock: id | null }. */
  const dailyIds = (date) => ({ respec: dailyPlayed(date, 'respec')?.id ?? null, stock: dailyPlayed(date, 'stock')?.id ?? null });
  /** Which of them were given up (binned): { respec: bool, stock: bool }. */
  const dailyGivenUp = (date) => ({ respec: !!dailyPlayed(date, 'respec')?.binned, stock: !!dailyPlayed(date, 'stock')?.binned });

  async function api(req, res, url, remoteReq = false) {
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
        matsumiUrl: await matsumiAt(),
        settings: store.settings,
        dailyPlayed: dailyIds(d),
        dailyGivenUp: dailyGivenUp(d),
        stock: { specs: Object.keys(store.stockSpecs).length, fh6: await fh6Meta(), boardMissing: b.cars.filter((c) => !store.stockSpecs[c.key]).length },
        viewer: { remote: remoteReq },
        capture: capture ? { telemetry: capture.settings.telemetry.enabled, screenshots: capture.settings.screenshots.enabled } : null,
        summary: summary(store.drafts),
        unlocked: store.unlocked,
      });
    }
    if (parts[1] === 'summary' && parts.length === 2 && method === 'GET') {
      // The hub's Garage widget reads today's dailies from `dailyPlayed` (an id when played, given up counts).
      return send(res, 200, { ...summary(store.drafts), dailyPlayed: dailyIds(today()) });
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
      const { game, opts } = dealOptions((k) => url.searchParams.get(k));
      try {
        if (mode === 'daily') {
          const date = today();
          const played = dailyPlayed(date, game);
          return send(res, 200, { deal: await dealFor(b, { mode, game, seed: seedForDaily(date, game), date, opts }), played: played?.id ?? null, givenUp: !!played?.binned });
        }
        const given = url.searchParams.get('seed');
        const seed = given === null ? randomSeed() : Number(given);
        if (!isSeed(seed)) throw fail('Seed must be a whole number from 0 to 4294967295.');
        return send(res, 200, { deal: await dealFor(b, { mode, game, seed, date: null, opts }), played: null });
      } catch (err) {
        if (err.code === 'no-stock-cars') return send(res, 409, { error: err.message, code: err.code });
        throw err;
      }
    }

    // ---- stock specs ----
    if (parts[1] === 'stock-specs' && parts.length === 2) {
      if (method === 'GET') {
        const b = await board.get();
        const fh6 = await getFh6();
        const fh6ByKey = new Map(fh6.cars.map((c) => [specKey(c.name), c]));
        const specs = Object.entries(store.stockSpecs).map(([key, sp]) => ({ key, ...sp, onBoard: b.cars.some((c) => c.key === key), fh6: fh6ByKey.has(key) }))
          .sort((x, y) => x.car.localeCompare(y.car, undefined, { sensitivity: 'base' }));
        const missing = b.cars.filter((c) => !store.stockSpecs[c.key]).map((c) => {
          const fc = fh6ByKey.get(c.key);
          return { key: c.key, car: c.car, board: { pi: c.best.pi, class: c.best.class }, drivetrain: c.drivetrain, drivetrainSource: c.drivetrainSource, fh6: fc ? { stockPi: fc.stockPI, stockClass: fc.stockClass } : null };
        });
        return send(res, 200, { specs, missing, fh6: await fh6Meta() });
      }
      if (method === 'POST') return send(res, 200, { spec: await store.setStockSpec(await readJson(req)) });
      if (method === 'DELETE') return send(res, 200, { spec: await store.removeStockSpec(specKey(url.searchParams.get('car'))) });
    }

    // ---- the FH6 car list (downloaded onto this PC only when you ask) ----
    if (parts[1] === 'fh6' && parts.length === 2 && method === 'GET') {
      const fh6 = await getFh6();
      const q = String(url.searchParams.get('q') ?? '').trim().toLowerCase().slice(0, 80);
      const matches = q.length >= 2 ? fh6.cars.filter((c) => c.name.toLowerCase().includes(q)).slice(0, 25).map((c) => {
        const dt = guessDrivetrain(c.name, c.type);
        return { ...c, drivetrain: dt.drivetrain, drivetrainSource: dt.source, spec: store.stockSpecs[specKey(c.name)] ?? null };
      }) : [];
      return send(res, 200, { ...(await fh6Meta()), facets: fh6Facets(fh6.cars), matches });
    }
    if (parts[1] === 'fh6' && parts[2] === 'import' && parts.length === 3 && method === 'POST') {
      const input = await readJson(req, MAX_IMPORT);
      let text;
      let source;
      if (typeof input.html === 'string' && input.html.trim()) {
        text = input.html;
        source = `file: ${String(input.name ?? '').replace(/[^\w .()-]/g, '').slice(0, 80) || 'saved page'}`;
      } else {
        ({ text, url: source } = await fetchFh6Page({ fetchImpl: fh6Fetch }));
      }
      const data = await saveFh6(text, { file: fh6File, source });
      fh6Cache = null;
      return send(res, 200, { ...(await fh6Meta()), counts: data.counts });
    }

    // ---- data capture: FH6 Data Out telemetry and upgrade-shop screenshots (js-spec-idm#32) ----
    // Anyone allowed in can look. Changing anything (settings, ordinal links, typed-in parts) only
    // works from this PC: over the tailnet (the phone) it is read-only.
    if (['capture', 'telemetry', 'parts'].includes(parts[1])) {
      if (!capture) return send(res, 503, { error: 'Data capture is not set up in this Garage.' });
      const write = method !== 'GET' && method !== 'HEAD';
      if (write && remoteReq) return send(res, 403, { error: 'Only on the PC: the phone can look at captured data but not change it.', code: 'pc-only' });
      const route = `${method} ${parts.slice(1).join('/')}`;
      if (route === 'GET capture') return send(res, 200, { ...capture.status(), readOnly: remoteReq });
      if (route === 'PUT capture/settings') return send(res, 200, { ...(await capture.updateSettings(await readJson(req))), readOnly: false });
      if (route === 'POST capture/scan') {
        if (!capture.watcher.watching) throw fail('Screenshot reading is off. Switch it on in Settings first.', 409);
        await capture.watcher.scanNow();
        return send(res, 200, capture.status());
      }
      if (route === 'POST capture/backfill') return send(res, 200, { ...(await capture.backfill(await readJson(req))), readOnly: false });
      if (route === 'GET telemetry') return send(res, 200, { status: capture.status().telemetry, sightings: capture.recorder.sightings(), readOnly: remoteReq });
      if (route === 'POST telemetry/ordinals') {
        const fh6 = await getFh6();
        return send(res, 200, { link: await capture.linkOrdinal(await readJson(req), fh6.cars) });
      }
      if (route === 'DELETE telemetry/ordinals') return send(res, 200, { removed: await capture.unlinkOrdinal(url.searchParams.get('ordinal')) });
      if (route === 'GET parts') {
        const fh6 = await getFh6();
        return send(res, 200, { ...capture.partsView({ stockSpecs: store.stockSpecs, fh6Cars: fh6.cars }), piPairs: pairsByCar(store.piPairs), status: capture.status(), readOnly: remoteReq });
      }
      if (route === 'POST parts') return send(res, 201, { observation: await capture.addManual(await readJson(req)) });
      if (method === 'DELETE' && parts[2] === 'review' && parts.length === 4) {
        let id;
        try { id = decodeURIComponent(parts[3]); } catch { throw fail('That screenshot id is not valid.'); }
        return send(res, 200, { dismissed: await capture.dismissReview(id) });
      }
      return send(res, 404, { error: 'No such API route.' });
    }

    // ---- the game's own PI for the build on the build screen (js-spec-idm#90) ----
    // Anyone allowed in can look; setting, clearing or marking it stale only works from this PC.
    if (parts[1] === 'real-pi') {
      const write = method !== 'GET' && method !== 'HEAD';
      if (write && remoteReq) return send(res, 403, { error: 'Only on the PC: the phone can see the game\'s PI but not change it.', code: 'pc-only' });
      const route = `${method} ${parts.slice(1).join('/')}`;
      if (route === 'GET real-pi') {
        // ?car=&cls= also asks for a Data Out offer for that car near that class.
        const carName = String(url.searchParams.get('car') ?? '').slice(0, 200);
        const cls = String(url.searchParams.get('cls') ?? '').toUpperCase();
        return send(res, 200, { bench: store.bench, offer: carName ? offerFor(carName, cls) : null, readOnly: remoteReq, telemetry: !!capture });
      }
      if (route === 'PUT real-pi') {
        const input = await readJson(req);
        const { car, game, limits } = await cardFromInput(input);
        const build = computeBuild(car, input.choices, limits);
        const { record, pair } = readRealPi(input, { car, choices: build.choices, game, build });
        const out = await store.setRealPi({ record, pair });
        return send(res, 200, { bench: out.record, pair });
      }
      if (route === 'DELETE real-pi') return send(res, 200, await store.clearRealPi());
      if (route === 'POST real-pi/stale') {
        const input = await readJson(req);
        return send(res, 200, { bench: await store.markBenchStale(typeof input.at === 'string' ? input.at : null) });
      }
      return send(res, 404, { error: 'No such API route.' });
    }

    // ---- settings ----
    if (parts[1] === 'settings' && parts.length === 2) {
      if (method === 'GET') return send(res, 200, { settings: store.settings });
      if (method === 'PUT') return send(res, 200, { settings: await store.updateSettings(await readJson(req)) });
    }

    // ---- drafts ----
    if (parts[1] === 'drafts' && parts.length === 2) {
      if (method === 'GET') {
        // record: how the model's calls have held up against your real runs (the History page).
        return send(res, 200, { drafts: store.drafts.slice().reverse(), summary: summary(store.drafts), record: callRecord(store.drafts), unlocked: store.unlocked });
      }
      if (method === 'POST') {
        const input = await readJson(req);
        const { b, d, car, mode, game, seed, date, opts, limits } = await cardFromInput(input, { lockIn: true });
        if (game === 'stock' && car.basePi >= limits.capPi) throw fail(`The ${car.car} is already ${car.basePi} PI stock, at or over the ${d.cap.label} cap. Pick another car.`, 409);
        const build = computeBuild(car, input.choices, limits);
        // The game's PI for this build, when the page showed it as current (it sends the reading's
        // time) and it still is: then the cap and the class are checked against the game's number.
        const bench = store.bench;
        const realPi = bench && typeof input.realPiAt === 'string' && input.realPiAt === bench.at && realPiState(bench, car, build.choices) === 'current' ? bench : null;
        const shown = applyRealPi(build, realPi, realPi ? 'current' : 'none');
        const problem = lockProblem(shown, car.target ?? null);
        if (problem) throw fail(`That build can't be locked in: ${realPi ? `the game says ${realPi.pi}. ` : ''}${problem}`);
        const prediction = game === 'respec'
          ? predictRespec(b.model, build, computeBuild(car, car.fitted), car.realMs)
          : predict(b.model, build);
        const draft = {
          id: randomUUID(),
          mode,
          game,
          seed,
          date: date ?? today(),
          createdAt: new Date().toISOString(),
          cap: car.target ? { cls: car.target.cls, pi: car.target.pi, min: car.target.min, label: car.target.label } : d.cap,
          budget: limits.budget,
          handSize: d.hand.length,
          opts: game === 'stock' ? opts : undefined,
          car,
          choices: build.choices,
          build,
          prediction,
          placement: placement(b.runs, prediction.ms, shown.piClass),
          // The PI the result is scored with, fixed now like the predicted time (js-spec-idm#94).
          lockInPi: { pi: shown.pi, cls: shown.piClass, source: realPi ? 'game' : 'garage', at: realPi ? realPi.at : null },
          result: null,
          matsumi: null,
        };
        // Checked again inside the write queue: two lock-ins sent at once can't both be today's daily,
        // and the game's reading must still be the same one, not marked stale, cleared or replaced by
        // a write that landed after the check above.
        const saved = await store.addDraft(draft, (data) => {
          if (mode === 'daily' && data.drafts.some((x) => x.mode === 'daily' && x.date === date && x.game === game)) throw fail('You\'ve already played that daily draft.', 409);
          if (!realPi) return;
          const now = data.bench;
          if (!now || now.at !== realPi.at || now.pairId !== realPi.pairId || now.staleAt) throw fail('The game\'s PI for this build changed while it was being locked in. Check it and lock in again.', 409);
          // The build screen's real PI moves onto the draft.
          draft.realPi = { ...now, draftId: draft.id };
          data.bench = null;
        });
        return send(res, 201, { draft: saved });
      }
    }

    if (parts[1] === 'drafts' && parts.length >= 3) {
      const id = decodeURIComponent(parts[2]);
      if (parts.length === 3) {
        if (method === 'GET') {
          const d = store.get(id);
          return d ? send(res, 200, { draft: d }) : send(res, 404, { error: 'That draft no longer exists.' });
        }
        if (method === 'DELETE') {
          // A free draft is deleted; a daily is marked binned and still counts as that day's go.
          const gone = await store.binDraft(id);
          return send(res, 200, { draft: gone, givenUp: !!gone.binned });
        }
      }

      // The game's PI for a locked-in draft: PC only to set or clear. Its parts can't change any more,
      // so it stays current; its time prediction stays the one made at lock-in.
      if (parts.length === 4 && parts[3] === 'real-pi' && (method === 'PUT' || method === 'DELETE')) {
        if (remoteReq) return send(res, 403, { error: 'Only on the PC: the phone can see the game\'s PI but not change it.', code: 'pc-only' });
        if (method === 'DELETE') return send(res, 200, await store.clearRealPi(id));
        const d = store.get(id);
        if (!d) return send(res, 404, { error: 'That draft no longer exists.' });
        const { record, pair } = readRealPi(await readJson(req), { car: d.car, choices: d.choices, game: d.game ?? null, build: d.build, draftId: d.id });
        const out = await store.setRealPi({ draftId: d.id, record, pair });
        return send(res, 200, { draft: out.draft, pair });
      }

      if (parts.length === 4 && parts[3] === 'tune' && method === 'GET') {
        const found = store.get(id);
        if (!found) return send(res, 404, { error: 'That draft no longer exists.' });
        const d = draftWithRealPi(found); // Tune gets the game's class when the draft has one
        // `input` is the car in Tune's own shape: the page puts it in the "Open in Tune" link (?car=),
        // so it's sent even when Tune's maths file isn't here.
        const input = tuneInputFor(d);
        const t = await getTune();
        if (!t.available) return send(res, 200, { available: false, reason: t.reason, tuneUrl, input });
        try {
          return send(res, 200, { available: true, sheet: tuneSheet(t.lib, d), tuneUrl, input });
        } catch (err) {
          return send(res, 200, { available: false, reason: `Tune couldn't work this car out: ${err.message}`, tuneUrl, input });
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
          const priorResults = live(data.drafts).filter((x) => x.result).length;
          const at = new Date().toISOString();
          d.result = { at, date: today(), realMs, ...score };
          const streak = streaks(live(data.drafts)).current;
          const runs = b.available ? b.runs : [];
          // Scored with the PI known at lock-in: a real PI set on the draft afterwards is shown, but
          // can't move the result into another class's board or trophies (js-spec-idm#94).
          const scored = draftAtLockIn(d);
          const place = placement(runs, realMs, scored.build.piClass);
          d.result.placement = place;
          d.result.streak = streak;
          const earned = earnedAchievements({ draft: scored, score, realMs, board: { recordMs: place.recordMs, classBestMs: place.classBestMs }, streak, priorResults });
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
        if (d.matsumi || loggingNow.has(id)) throw fail('This run is already on your Matsumi board.', 409);
        loggingNow.add(id);
        try {
          // The PI known at lock-in, the same one the result was scored with, so Matsumi's board and
          // Garage's always agree; a real PI set on the draft later is for information (js-spec-idm#94).
          const { run, sent } = await logRun(draftAtLockIn(d), { url: await matsumiAt() });
          const updated = await store.updateDraft(id, (x) => {
            x.matsumi = { at: new Date().toISOString(), runId: run?.id ?? null };
            return structuredClone(x);
          });
          await board.get({ fresh: true }).catch(() => {});
          return send(res, 201, { draft: updated, sent });
        } finally {
          loggingNow.delete(id);
        }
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
  // A Matsumi URL you set is used as it is. Without one, Garage finds Matsumi each time: the port
  // Matsumi saved (once it answers as Matsumi), else 4174.
  const setMatsumi = process.env.GARAGE_MATSUMI_URL ?? mine.matsumiUrl;
  const matsumiUrl = matsumiLocator({ configured: setMatsumi === undefined ? null : checkMatsumiUrl(setMatsumi) });
  const tuneLib = process.env.GARAGE_TUNE_LIB ?? mine.tuneLib ?? DEFAULT_TUNE_LIB;
  const tuneUrl = process.env.GARAGE_TUNE_URL ?? mine.tuneUrl ?? DEFAULT_TUNE_URL;
  const store = await new Store(dataFile).load();
  const fh6File = process.env.GARAGE_FH6 ?? path.join(path.dirname(path.resolve(dataFile)), 'fh6-cars.json');
  // The runs file is picked again on every load, so a %APPDATA% file Matsumi creates later wins
  // over the old sibling copy without a restart (unless GARAGE_MATSUMI_RUNS or matsumiRuns is set).
  const board = createBoard(async () => {
    const { file } = await resolveMatsumiFile({ local: mine });
    const url = await matsumiUrl();
    return { ...(await loadBoard({ url, file })), file, url };
  });
  const first = await board.get();
  const tune = await loadTuneLib(tuneLib);

  const remote = loadRemote();
  const capture = await new Capture({ dataDir: path.dirname(path.resolve(dataFile)), store }).load();
  const cap = await capture.apply();
  const server = createServer({ store, board, tune: async () => tune, matsumiUrl, tuneUrl, remote, fh6File, capture, badgeDir: path.join(path.dirname(path.resolve(dataFile)), 'badges') });
  const fh6 = await loadFh6(fh6File);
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
    console.log(`  Matsumi:     ${first.available ? `${first.runs.length} runs from ${first.source === 'api' ? first.url : first.file} (read-only)` : first.reason}`);
    if (first.available && first.model) console.log(`  Model:       ${first.model.n} runs, leave-one-out error ±${first.model.metrics.looMae.toFixed(2)}s (mean)`);
    console.log(`  Tune:        ${tune.available ? tune.file : `${tune.reason} (${tuneLib})`}`);
    console.log(`  FH6 list:    ${fh6.available ? `${fh6.count} cars, fetched ${String(fh6.fetchedAt).slice(0, 10)} (${fh6File})` : `${fh6.reason} Run npm run fh6 or use the Stock specs page.`}`);
    console.log(`  Stock specs: ${Object.keys(store.stockSpecs).length}`);
    console.log(`  Telemetry:   ${cap.telemetry.listening ? `listening for FH6 Data Out on ${cap.telemetry.address}:${cap.telemetry.port}` : cap.telemetry.error || 'off (Settings)'}`);
    console.log(`  Screenshots: ${cap.screenshots.watching ? `reading new screenshots in ${cap.screenshots.folder}` : cap.screenshots.error || 'off (Settings)'}`);
    console.log(`  Ctrl+C to stop.\n`);
  });
  // Save the last telemetry peaks before Ctrl+C ends the process.
  process.once('SIGINT', () => { capture.stop().catch(() => {}).finally(() => process.exit(0)); });
}

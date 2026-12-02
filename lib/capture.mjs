// Data capture for real FH6 part prices and PI (js-spec-idm#32): the Data Out telemetry recorder,
// the screenshot reader and the parts data they fill. This collects data only; Garage's
// prediction model (lib/garage.mjs) is not changed by anything here.
//
// Settings live in data/garage.json under settings.capture:
//   { telemetry: { enabled: false, port: 5300 },
//     screenshots: { enabled: false, folder: '', since: null } }   folder '' = Game Bar's default

import path from 'node:path';
import { JsonFile } from './jsonfile.mjs';
import { TelemetryRecorder } from './telemetry-udp.mjs';
import { isPort, isOrdinal, DEFAULT_TELEMETRY_PORT } from './telemetry.mjs';
import { ScreenWatcher, defaultScreenshotFolder, checkFolder, checkSince } from './screenwatch.mjs';
import { parseShopScreen, validateManual } from './shopocr.mjs';
import { emptyParts, normaliseParts, addObservation, addReview, removeReview, applySeed, garageEquivalent } from './partsdata.mjs';
import { windowsOcr } from './ocr.mjs';
import { carTraits } from './cars.mjs';
import { guessDrivetrain } from './fh6.mjs';
import { specKey } from './stockspecs.mjs';

const fail = (msg, status = 400) => Object.assign(new Error(msg), { status });

export const DEFAULT_CAPTURE = Object.freeze({
  telemetry: Object.freeze({ enabled: false, port: DEFAULT_TELEMETRY_PORT }),
  screenshots: Object.freeze({ enabled: false, folder: '', since: null }),
});

/** The capture settings from the store's settings, with defaults filled in. */
export function captureSettings(settings) {
  const c = settings?.capture ?? {};
  const t = c.telemetry ?? {};
  const s = c.screenshots ?? {};
  return {
    telemetry: { enabled: t.enabled === true, port: isPort(t.port) ? t.port : DEFAULT_TELEMETRY_PORT },
    screenshots: { enabled: s.enabled === true, folder: typeof s.folder === 'string' ? s.folder : '', since: typeof s.since === 'string' ? s.since : null },
  };
}

/** Check a settings change. Returns { ok, next } or { ok: false, error }. */
export function checkCaptureInput(input, current, nowIso) {
  const next = structuredClone(current);
  const t = input?.telemetry;
  if (t !== undefined) {
    if (!t || typeof t !== 'object') return { ok: false, error: 'telemetry must be an object.' };
    if (t.enabled !== undefined) {
      if (typeof t.enabled !== 'boolean') return { ok: false, error: 'telemetry.enabled is true or false.' };
      next.telemetry.enabled = t.enabled;
    }
    if (t.port !== undefined) {
      const port = typeof t.port === 'number' ? t.port : Number(String(t.port).trim());
      if (!isPort(port)) return { ok: false, error: 'The telemetry port is a whole number from 1024 to 65535 (FH6 uses 5300 unless you change it).' };
      next.telemetry.port = port;
    }
  }
  const s = input?.screenshots;
  if (s !== undefined) {
    if (!s || typeof s !== 'object') return { ok: false, error: 'screenshots must be an object.' };
    if (s.folder !== undefined) {
      const f = checkFolder(s.folder);
      if (!f.ok) return { ok: false, error: f.error };
      if (f.folder !== next.screenshots.folder) next.screenshots.since = nowIso;
      next.screenshots.folder = f.folder;
    }
    if (s.enabled !== undefined) {
      if (typeof s.enabled !== 'boolean') return { ok: false, error: 'screenshots.enabled is true or false.' };
      if (s.enabled && !current.screenshots.enabled) next.screenshots.since = nowIso; // only screenshots from now on
      next.screenshots.enabled = s.enabled;
    }
  }
  return { ok: true, next };
}

export class Capture {
  /**
   * @param dataDir    data/ (telemetry.json, ordinals.json, parts-observed.json, ...)
   * @param store      the Garage store (settings.capture lives in data/garage.json)
   * @param ocr        async (file) => OCR output; defaults to Windows OCR through PowerShell
   * @param platform   process.platform (tests pass 'win32' or 'linux')
   * @param recorder / watcher   prebuilt ones (tests)
   */
  constructor({ dataDir, store, ocr = windowsOcr, platform = process.platform, home, now = Date.now, recorder, watcher, watcherOptions = {} }) {
    this.store = store;
    this.platform = platform;
    this.home = home;
    this.now = now;
    this.ocrRunner = ocr;
    this.recorder = recorder ?? new TelemetryRecorder({ dataDir, now });
    this.parts = new JsonFile(path.join(dataDir, 'parts-observed.json'), emptyParts, { normalise: normaliseParts });
    this.watcher = watcher ?? new ScreenWatcher({ dataDir, now, ocr: (f) => this.ocrRunner(f), onResult: (out, meta) => this.ingest(out, meta), ...watcherOptions });
    this.telemetryError = '';
    this.screenshotError = '';
  }

  async load() {
    await Promise.all([this.recorder.load(), this.parts.load(), this.watcher.load()]);
    if (!this.parts.data.seeded.length) await this.parts.mutate((d) => applySeed(d));
    return this;
  }

  get settings() { return captureSettings(this.store.settings); }
  get ocrSupported() { return this.platform === 'win32'; }
  folderFor(s = this.settings) { return s.screenshots.folder || defaultScreenshotFolder({ platform: this.platform, home: this.home }); }

  /** Start or stop the listener and the watcher to match the settings. Errors are kept for the status. */
  async apply() {
    const s = this.settings;
    this.telemetryError = '';
    if (s.telemetry.enabled) {
      try { await this.recorder.start(s.telemetry.port); } catch (err) { this.telemetryError = err.message; }
    } else if (this.recorder.listening) await this.recorder.stop();

    this.screenshotError = '';
    const folder = this.folderFor(s);
    if (s.screenshots.enabled && !this.ocrSupported) {
      this.watcher.stop();
      this.screenshotError = 'Screenshot reading uses Windows\' built-in OCR, so it only works on Windows. Type values in with the form instead.';
    } else if (s.screenshots.enabled && folder) {
      const since = Date.parse(s.screenshots.since ?? '') || this.now();
      if (this.watcher.folder !== folder || this.watcher.since !== since) {
        try { await this.watcher.start(folder, { since }); } catch (err) { this.screenshotError = err.message; }
      }
    } else this.watcher.stop();
    return this.status();
  }

  async updateSettings(input) {
    const v = checkCaptureInput(input, this.settings, new Date(this.now()).toISOString());
    if (!v.ok) throw fail(v.error);
    await this.store.setCaptureSettings(v.next);
    return this.apply();
  }

  /**
   * "Read older screenshots": read every screenshot in the folder taken since `input.since` (a date
   * up to 30 days back), not only the ones taken after reading was switched on. Switches reading on.
   * Screenshots already read are skipped by their hash; non-shop screenshots are skipped quietly.
   */
  async backfill(input) {
    const v = checkSince(input?.since, this.now());
    if (!v.ok) throw fail(v.error);
    if (!this.ocrSupported) throw fail('Screenshot reading uses Windows\' built-in OCR, so it only works on Windows. Type values in with the form instead.', 409);
    const next = structuredClone(this.settings);
    next.screenshots.enabled = true;
    next.screenshots.since = new Date(v.ms).toISOString();
    await this.store.setCaptureSettings(next);
    const before = { ...this.watcher.counts };
    await this.apply();
    if (this.screenshotError) throw fail(this.screenshotError, 409);
    await this.watcher.initialScan;
    await this.watcher.scanNow();
    const c = this.watcher.counts;
    return {
      ...this.status(),
      backfill: { since: next.screenshots.since, read: c.read - before.read, saved: c.saved - before.saved, review: c.review - before.review, notShop: c.notShop - before.notShop },
    };
  }

  async stop() {
    this.watcher.stop();
    await this.recorder.stop();
  }

  status() {
    const s = this.settings;
    return {
      settings: s,
      telemetry: { ...this.recorder.status(), enabled: s.telemetry.enabled, error: this.telemetryError || this.recorder.status().error },
      screenshots: {
        ...this.watcher.status(),
        enabled: s.screenshots.enabled,
        folder: this.folderFor(s),
        folderIsDefault: !s.screenshots.folder,
        ocr: this.ocrSupported ? 'windows' : 'unavailable',
        error: this.screenshotError || this.watcher.status().error,
      },
      parts: { cars: Object.keys(this.parts.data.cars).length, review: this.parts.data.review.length, problem: this.parts.problem },
    };
  }

  // ---------- screenshots -> parts data ----------

  /** What the watcher calls with each screenshot's OCR. */
  async ingest(ocrOut, { file, hash, at }) {
    const p = parseShopScreen(ocrOut);
    if (!p.shop) return 'not-shop';
    if (!p.needsLook) {
      await this.parts.mutate((d) => addObservation(d, p, { at, source: 'screenshot', file }));
      return 'saved';
    }
    const lines = (ocrOut?.lines ?? []).slice(0, 80).map((l) => String(l.text).slice(0, 120));
    await this.parts.mutate((d) => addReview(d, { id: hash.slice(0, 16), at, file, parsed: p, reasons: p.reasons, lines }));
    return 'review';
  }

  /** A typed-in observation (manual fallback, or fixing a "needs a look" row). */
  async addManual(input) {
    const v = validateManual(input);
    if (!v.ok) throw fail(v.error);
    const reviewId = typeof input.reviewId === 'string' ? input.reviewId.slice(0, 40) : '';
    const at = new Date(this.now()).toISOString();
    return this.parts.mutate((d) => {
      const rev = reviewId ? removeReview(d, reviewId) : null;
      return addObservation(d, v.obs, { at, source: rev ? 'screenshot (checked)' : 'typed in', file: rev?.file ?? '' });
    });
  }

  dismissReview(id) {
    return this.parts.mutate((d) => {
      const gone = removeReview(d, id);
      if (!gone) throw fail('That screenshot is no longer waiting for a look.', 404);
      return gone;
    });
  }

  /** Parts grouped per car, each with Garage's closest option for comparison. */
  partsView({ stockSpecs = {}, fh6Cars = [] } = {}) {
    const fh6 = new Map(fh6Cars.map((c) => [specKey(c.name), c]));
    const cars = Object.entries(this.parts.data.cars).map(([key, c]) => {
      const spec = stockSpecs[specKey(c.car)];
      const listed = fh6.get(specKey(c.car));
      const drivetrain = spec?.drivetrain ?? guessDrivetrain(c.car, listed?.type ?? '').drivetrain ?? 'RWD';
      const aspiration = carTraits(c.car, drivetrain).aspiration;
      const parts = Object.values(c.parts).map((p) => {
        const latest = p.observations[p.observations.length - 1] ?? null;
        const garage = garageEquivalent(p, { drivetrain, aspiration });
        return {
          part: p.part,
          level: p.level,
          count: p.observations.length,
          latest,
          observations: p.observations,
          garage,
          gap: garage && latest ? {
            credits: latest.priceCr === null ? null : latest.priceCr - garage.credits,
            pi: latest.piDelta === null ? null : latest.piDelta - garage.pi,
          } : null,
        };
      }).sort((a, b) => (b.latest?.piDelta ?? 0) - (a.latest?.piDelta ?? 0) || a.part.localeCompare(b.part));
      return { key, car: c.car, stockClass: c.stockClass, stockPi: c.stockPi, assumed: { drivetrain, aspiration }, parts };
    }).sort((a, b) => a.car.localeCompare(b.car));
    return { cars, review: this.parts.data.review.slice().reverse() };
  }

  // ---------- telemetry ordinals ----------

  linkOrdinal(input, fh6Cars) {
    const ordinal = Number(input?.ordinal);
    if (!isOrdinal(ordinal)) throw fail('That is not a car ordinal.');
    const name = String(input?.car ?? '').trim().replace(/\s+/g, ' ');
    if (!name) throw fail('Which car?');
    const match = fh6Cars.find((c) => specKey(c.name) === specKey(name));
    if (!match) throw fail(fh6Cars.length ? 'Pick the car from the FH6 car list.' : 'Get the FH6 car list first (Stock specs page), then link the car.', fh6Cars.length ? 400 : 409);
    return this.recorder.linkOrdinal(ordinal, match.name);
  }

  unlinkOrdinal(input) {
    const ordinal = Number(input);
    if (!isOrdinal(ordinal)) throw fail('That is not a car ordinal.');
    return this.recorder.unlinkOrdinal(ordinal);
  }
}


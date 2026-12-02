// Drafts, settings, achievements and your stock specs live in one readable JSON file (data/garage.json).
// Writes are atomic (temp file + rename) and queued, and memory only changes once the file is
// safely on disk. A broken file is refused rather than overwritten. A dated backup is taken
// before the first change each day.

import fs from 'node:fs/promises';
import path from 'node:path';
import { validateStockSpec } from './stockspecs.mjs';
import { addPair } from './realpi.mjs';

const KEEP_BACKUPS = 30;
const localDate = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
const fail = (msg, status) => Object.assign(new Error(msg), { status });

export const DEFAULT_SETTINGS = { matsumiLogging: false };
export const GAMES = ['respec', 'stock']; // settings.game: the last mode you played (absent = re-spec)

/**
 * A binned daily stays in the file as `binned: true`, so it still uses up that day's go. Everything
 * else (history, summary, streaks, the draft routes) only sees the drafts that aren't binned. Files
 * from before this have no `binned` field, which reads as not binned.
 */
export const live = (drafts) => drafts.filter((d) => !d.binned);

export class Store {
  constructor(file) {
    this.file = path.resolve(file);
    this.backupDir = path.join(path.dirname(this.file), 'backups');
    this.data = Store.empty();
    this.queue = Promise.resolve();
    this.lastDailyBackup = null;
    this.tmpCount = 0;
  }

  static empty() {
    return { version: 1, drafts: [], settings: { ...DEFAULT_SETTINGS }, unlocked: {}, stockSpecs: {}, bench: null, piPairs: [] };
  }

  async load() {
    try {
      const parsed = JSON.parse(await fs.readFile(this.file, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not a garage file');
      this.data = {
        version: 1,
        drafts: Array.isArray(parsed.drafts) ? parsed.drafts : [],
        settings: { ...DEFAULT_SETTINGS, ...(parsed.settings && typeof parsed.settings === 'object' ? parsed.settings : {}) },
        unlocked: parsed.unlocked && typeof parsed.unlocked === 'object' ? parsed.unlocked : {},
        stockSpecs: parsed.stockSpecs && typeof parsed.stockSpecs === 'object' && !Array.isArray(parsed.stockSpecs) ? parsed.stockSpecs : {},
        // The game's PI for the build on the build screen (one at a time), and every real-vs-predicted pair.
        bench: parsed.bench && typeof parsed.bench === 'object' && !Array.isArray(parsed.bench) && Number.isInteger(parsed.bench.pi) ? parsed.bench : null,
        piPairs: Array.isArray(parsed.piPairs) ? parsed.piPairs.filter((p) => p && typeof p === 'object') : [],
      };
    } catch (err) {
      // A broken file is never silently replaced - stop and say so.
      if (err.code !== 'ENOENT') throw new Error(`Could not read ${this.file}: ${err.message}`);
    }
    return this;
  }

  /** Your drafts, without binned dailies. */
  get drafts() { return live(this.data.drafts); }
  /** Every draft in the file, binned dailies too: only for "has this daily been played?". */
  get allDrafts() { return this.data.drafts; }
  get settings() { return this.data.settings; }
  get unlocked() { return this.data.unlocked; }
  get stockSpecs() { return this.data.stockSpecs; }
  /** The game's PI for the build on the build screen (a lib/realpi.mjs record), or null. */
  get bench() { return this.data.bench; }
  get piPairs() { return this.data.piPairs; }
  get(id) { return this.data.drafts.find((d) => d.id === id && !d.binned) ?? null; }

  /** Serialise every change. fn works on a copy; the copy only replaces memory after the write lands. */
  mutate(fn) {
    const next = this.queue.then(async () => {
      const draft = structuredClone(this.data);
      const result = await fn(draft);
      await this.#dailyBackup();
      await this.#write(draft);
      this.data = draft;
      return result;
    });
    this.queue = next.catch(() => {});
    return next;
  }

  async #write(data) {
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.${++this.tmpCount}.tmp`;
    try {
      await fs.writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`);
      await fs.rename(tmp, this.file);
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
  }

  async backup(reason = 'daily') {
    try {
      await fs.access(this.file);
    } catch {
      return null; // nothing to back up yet
    }
    await fs.mkdir(this.backupDir, { recursive: true });
    const stamp = reason === 'daily' ? localDate() : new Date().toISOString().replace(/[:.]/g, '-');
    const target = path.join(this.backupDir, `garage-${stamp}${reason === 'daily' ? '' : `-${reason}`}.json`);
    await fs.copyFile(this.file, target);
    const all = (await fs.readdir(this.backupDir)).filter((f) => /^garage-.*\.json$/.test(f)).sort();
    for (const old of all.slice(0, Math.max(0, all.length - KEEP_BACKUPS))) {
      await fs.rm(path.join(this.backupDir, old), { force: true });
    }
    return target;
  }

  async #dailyBackup() {
    const today = localDate();
    if (this.lastDailyBackup === today) return;
    await this.backup('daily');
    this.lastDailyBackup = today;
  }

  /** `check(data)` runs inside the queue, just before the add, and may throw to refuse it. */
  addDraft(draft, check = null) {
    return this.mutate(async (data) => {
      check?.(data);
      data.drafts.push(draft);
      return draft;
    });
  }

  updateDraft(id, fn) {
    return this.mutate(async (data) => {
      const d = data.drafts.find((x) => x.id === id && !x.binned);
      if (!d) throw fail('That draft no longer exists.', 404);
      return fn(d, data);
    });
  }

  /**
   * Bin a draft. A free draft is deleted. A daily is only marked `binned: true` (its date and game
   * kept), so giving it up still counts as that day's one go and it can't be played again.
   */
  binDraft(id) {
    return this.mutate(async (data) => {
      const i = data.drafts.findIndex((d) => d.id === id && !d.binned);
      if (i === -1) throw fail('That draft no longer exists.', 404);
      const d = data.drafts[i];
      if (d.mode !== 'daily') return data.drafts.splice(i, 1)[0];
      d.binned = true;
      d.binnedAt = new Date().toISOString();
      return structuredClone(d);
    });
  }

  updateSettings(input) {
    return this.mutate(async (data) => {
      if (input && typeof input.matsumiLogging === 'boolean') data.settings.matsumiLogging = input.matsumiLogging;
      if (input && GAMES.includes(input.game)) data.settings.game = input.game;
      return data.settings;
    });
  }

  /** Data capture settings (telemetry and screenshots), already checked by lib/capture.mjs. */
  setCaptureSettings(capture) {
    return this.mutate(async (data) => {
      data.settings.capture = structuredClone(capture);
      return data.settings.capture;
    });
  }

  /** Add or replace one car's stock specs (validated here too, so nothing odd ever reaches the file). */
  setStockSpec(input) {
    const v = validateStockSpec(input);
    if (!v.ok) return Promise.reject(Object.assign(new Error(v.error), { status: 400, field: v.field }));
    return this.mutate(async (data) => {
      data.stockSpecs[v.key] = { ...v.spec, updatedAt: new Date().toISOString() };
      return { key: v.key, ...data.stockSpecs[v.key] };
    });
  }

  removeStockSpec(key) {
    return this.mutate(async (data) => {
      if (!data.stockSpecs[key]) throw fail('There are no stock specs for that car.', 404);
      const gone = data.stockSpecs[key];
      delete data.stockSpecs[key];
      return gone;
    });
  }

  // ---------- real in-game PI (js-spec-idm#90) ----------

  /**
   * Save the game's PI for a build and record its real-vs-predicted pair, in one write.
   * `draftId` null = the build on the build screen (it replaces any earlier one); otherwise that
   * locked-in draft.
   */
  setRealPi({ draftId = null, record, pair = null }) {
    return this.mutate(async (data) => {
      let target = null;
      if (draftId) {
        target = data.drafts.find((x) => x.id === draftId && !x.binned);
        if (!target) throw fail('That draft no longer exists.', 404);
        target.realPi = record;
      } else data.bench = record;
      if (pair) addPair(data.piPairs, pair);
      return { record: structuredClone(record), draft: target ? structuredClone(target) : null };
    });
  }

  /**
   * Clear the game's PI from the build screen (draftId null) or from a draft. Its pair stays in the
   * file but is marked `cleared`, so a mistyped number doesn't count in the calibration data.
   */
  clearRealPi(draftId = null) {
    return this.mutate(async (data) => {
      let target = null;
      if (draftId) {
        target = data.drafts.find((x) => x.id === draftId && !x.binned);
        if (!target) throw fail('That draft no longer exists.', 404);
      }
      const old = target ? target.realPi : data.bench;
      if (!old) throw fail('There\'s no real PI to clear.', 404);
      if (target) delete target.realPi;
      else data.bench = null;
      const pair = old.pairId ? data.piPairs.find((p) => p.id === old.pairId) : null;
      if (pair) pair.cleared = new Date().toISOString();
      return { cleared: structuredClone(old), draft: target ? structuredClone(target) : null };
    });
  }

  /**
   * The build on the build screen changed, so its real PI is from before that change. This sticks:
   * changing the part back doesn't make the old number current again. `at` names the reading the
   * page saw, so a newer one saved since is left alone.
   */
  markBenchStale(at = null) {
    return this.mutate(async (data) => {
      const b = data.bench;
      if (!b) return null;
      if (at && b.at !== at) return structuredClone(b);
      if (!b.staleAt) b.staleAt = new Date().toISOString();
      return structuredClone(b);
    });
  }
}

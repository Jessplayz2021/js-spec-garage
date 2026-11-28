// Drafts, settings and achievements live in one readable JSON file (data/garage.json).
// Writes are atomic (temp file + rename) and queued, and memory only changes once the file is
// safely on disk. A broken file is refused rather than overwritten. A dated backup is taken
// before the first change each day.

import fs from 'node:fs/promises';
import path from 'node:path';

const KEEP_BACKUPS = 30;
const localDate = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
const fail = (msg, status) => Object.assign(new Error(msg), { status });

export const DEFAULT_SETTINGS = { matsumiLogging: false };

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
    return { version: 1, drafts: [], settings: { ...DEFAULT_SETTINGS }, unlocked: {} };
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
      };
    } catch (err) {
      // A broken file is never silently replaced - stop and say so.
      if (err.code !== 'ENOENT') throw new Error(`Could not read ${this.file}: ${err.message}`);
    }
    return this;
  }

  get drafts() { return this.data.drafts; }
  get settings() { return this.data.settings; }
  get unlocked() { return this.data.unlocked; }
  get(id) { return this.data.drafts.find((d) => d.id === id) ?? null; }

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

  addDraft(draft) {
    return this.mutate(async (data) => {
      data.drafts.push(draft);
      return draft;
    });
  }

  updateDraft(id, fn) {
    return this.mutate(async (data) => {
      const d = data.drafts.find((x) => x.id === id);
      if (!d) throw fail('That draft no longer exists.', 404);
      return fn(d, data);
    });
  }

  removeDraft(id) {
    return this.mutate(async (data) => {
      const i = data.drafts.findIndex((d) => d.id === id);
      if (i === -1) throw fail('That draft no longer exists.', 404);
      return data.drafts.splice(i, 1)[0];
    });
  }

  updateSettings(input) {
    return this.mutate(async (data) => {
      if (input && typeof input.matsumiLogging === 'boolean') data.settings.matsumiLogging = input.matsumiLogging;
      return data.settings;
    });
  }
}

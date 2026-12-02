// Watches your screenshot folder for new upgrade-shop screenshots and reads them with OCR.
//
// - Read-only: screenshots are never moved, renamed, changed or deleted.
// - Only .png/.jpg/.jpeg files under the size cap, taken after watching was switched on.
// - fs.watch says when something changes; a scan every 30 s catches anything it missed.
// - A file is read once its size has stopped changing (debounced), and its SHA-256 goes into
//   data/screens-processed.json so it is never read twice, even after a restart.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { JsonFile } from './jsonfile.mjs';

export const IMAGE_EXT = /\.(png|jpe?g)$/i;
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
export const PROCESSED_CAP = 5000;
export const MAX_TRIES = 3;
export const BACKFILL_DAYS = 30; // "read older screenshots" goes back at most this far

/** The earliest "read screenshots since" allowed: local midnight, BACKFILL_DAYS days before today. */
export function earliestSince(nowMs) {
  const d = new Date(nowMs);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - BACKFILL_DAYS).getTime();
}

/**
 * A "read screenshots since" value: a date (YYYY-MM-DD, local midnight) or a date and time.
 * Returns { ok, ms } or { ok: false, error }. Not in the future, not before earliestSince().
 */
export function checkSince(raw, nowMs) {
  const t = String(raw ?? '').trim();
  let ms = NaN;
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (day) {
    const d = new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]));
    if (d.getFullYear() === Number(day[1]) && d.getMonth() === Number(day[2]) - 1 && d.getDate() === Number(day[3])) ms = d.getTime();
  } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(t)) ms = Date.parse(t);
  if (!Number.isFinite(ms)) return { ok: false, error: 'Pick a date, like 2026-12-02.' };
  if (ms > nowMs) return { ok: false, error: 'That date is in the future.' };
  if (ms < earliestSince(nowMs)) return { ok: false, error: `Garage reads screenshots from the last ${BACKFILL_DAYS} days at most.` };
  return { ok: true, ms };
}

/** Xbox Game Bar's default capture folder (%USERPROFILE%\Videos\Captures), worked out on this PC. */
export function defaultScreenshotFolder({ platform = process.platform, home = os.homedir() } = {}) {
  return platform === 'win32' ? path.join(home, 'Videos', 'Captures') : '';
}

/** A folder setting: an absolute path, at most 260 characters, no control characters. */
export function checkFolder(raw) {
  const f = String(raw ?? '').trim();
  if (!f) return { ok: true, folder: '' };
  if (f.length > 260 || /[\x00-\x1f]/.test(f)) return { ok: false, error: 'That folder path is too long or has odd characters in it.' };
  if (!path.isAbsolute(f)) return { ok: false, error: 'Give the full folder path, like C:\\Users\\you\\Videos\\Captures.' };
  return { ok: true, folder: path.normalize(f) };
}

export class ScreenWatcher {
  /**
   * @param dataDir   where screens-processed.json lives
   * @param ocr       async (filePath) => { width, height, lines }   (lib/ocr.mjs windowsOcr, or a fake)
   * @param onResult  async (ocrOutput, { file, hash, at }) => 'saved' | 'review' | 'not-shop'
   * @param schedule / cancel / watch / now   injectable timers, fs.watch and clock (tests)
   */
  constructor({ dataDir, ocr, onResult, now = Date.now, schedule = setTimeout, cancel = clearTimeout, repeat = setInterval, stopRepeat = clearInterval, watch = fs.watch, debounceMs = 1500, scanEveryMs = 30_000, maxBytes = MAX_IMAGE_BYTES } = {}) {
    Object.assign(this, { ocr, onResult, now, schedule, cancel, repeat, stopRepeat, watchImpl: watch, debounceMs, scanEveryMs, maxBytes });
    this.processed = new JsonFile(path.join(dataDir, 'screens-processed.json'), () => ({ version: 1, files: [] }), {
      normalise: (d) => ({ version: 1, files: Array.isArray(d?.files) ? d.files.filter((f) => f && typeof f.hash === 'string') : [] }),
    });
    this.folder = '';
    this.since = 0;
    this.watcher = null;
    this.interval = null;
    this.pending = new Map(); // name -> timer
    this.seen = new Map(); // name -> "size:mtime" already handled
    this.tries = new Map(); // name -> failed reads
    this.chain = Promise.resolve();
    this.initialScan = Promise.resolve([]);
    this.error = '';
    this.ocrProblem = '';
    this.counts = { read: 0, saved: 0, review: 0, notShop: 0, failed: 0, skipped: 0 };
    this.last = null;
  }

  async load() {
    await this.processed.load();
    this.hashes = new Set(this.processed.data.files.map((f) => f.hash));
    return this;
  }

  get watching() { return !!this.folder; }

  /** Start watching `folder`. Only files modified at or after `since` (ms) are read. */
  async start(folder, { since = this.now() } = {}) {
    this.stop();
    const st = await fsp.stat(folder).catch(() => null);
    if (!st?.isDirectory()) {
      this.error = 'That screenshot folder does not exist (yet). Take a screenshot with Win+Alt+PrtScn, or pick another folder.';
      throw Object.assign(new Error(this.error), { status: 400 });
    }
    this.folder = folder;
    this.since = since;
    this.seen.clear(); // "since" may have moved back: look at every file again (read ones are skipped by hash)
    this.tries.clear();
    this.error = '';
    try {
      this.watcher = this.watchImpl(folder, { persistent: false }, (_event, name) => { if (name) this.#poke(String(name)); });
      this.watcher.on?.('error', (err) => { this.error = `Watching stopped working (${err.message}); the 30 s scan carries on.`; });
    } catch (err) {
      this.error = `Can't watch that folder for changes (${err.message}); it is scanned every 30 s instead.`;
    }
    if (this.scanEveryMs) {
      this.interval = this.repeat(() => { this.scanNow({ skipPending: true }).catch(() => {}); }, this.scanEveryMs);
      this.interval?.unref?.();
    }
    this.initialScan = this.scanNow({ skipPending: true }).catch(() => []); // not awaited: a folder full of new screenshots must not hold up startup
    return this.status();
  }

  stop() {
    try { this.watcher?.close(); } catch {}
    this.watcher = null;
    if (this.interval) this.stopRepeat(this.interval);
    this.interval = null;
    for (const t of this.pending.values()) this.cancel(t);
    this.pending.clear();
    this.folder = '';
  }

  /** A change event for one file: wait until it has been quiet for debounceMs, then read it. */
  #poke(name) {
    if (!IMAGE_EXT.test(name) || name.includes('/') || name.includes('\\') || name.startsWith('.')) return;
    const old = this.pending.get(name);
    if (old) this.cancel(old);
    const t = this.schedule(() => { this.pending.delete(name); this.#enqueue(name); }, this.debounceMs);
    t?.unref?.();
    this.pending.set(name, t);
  }

  #enqueue(name) {
    const run = this.chain.then(() => this.processFile(name));
    this.chain = run.catch(() => {});
    return run;
  }

  /** Look at every image in the folder now. The 30 s timer skips files still settling (skipPending). Resolves when all are read. */
  async scanNow({ skipPending = false } = {}) {
    if (!this.folder) return [];
    let names;
    try {
      names = await fsp.readdir(this.folder);
    } catch (err) {
      this.error = `Couldn't read the screenshot folder: ${err.message}`;
      return [];
    }
    const wanted = names.filter((n) => IMAGE_EXT.test(n) && !n.startsWith('.') && !(skipPending && this.pending.has(n))).sort();
    for (const n of wanted) { const tm = this.pending.get(n); if (tm) { this.cancel(tm); this.pending.delete(n); } }
    return Promise.all(wanted.map((n) => this.#enqueue(n)));
  }

  /** Read one file in the watched folder. Returns what happened, for tests and the status line. */
  async processFile(name) {
    if (!this.folder) return 'stopped';
    const file = path.join(this.folder, name);
    let st;
    try { st = await fsp.stat(file); } catch { return 'gone'; }
    if (!st.isFile()) return 'skip';
    const sig = `${st.size}:${st.mtimeMs}`;
    if (this.seen.get(name) === sig || this.seen.get(name) === 'gave-up') return 'seen';
    if (st.mtimeMs < this.since) { this.seen.set(name, sig); return 'old'; }
    if (st.size > this.maxBytes || st.size === 0) { this.seen.set(name, sig); this.counts.skipped++; return 'too-big'; }
    let bytes;
    try { bytes = await fsp.readFile(file); } catch { return this.#failed(name, 'unreadable'); }
    if (bytes.length !== st.size) return 'busy'; // still being written; the next event or scan gets it
    const hash = createHash('sha256').update(bytes).digest('hex');
    this.seen.set(name, sig);
    if (this.hashes.has(hash)) return 'duplicate';
    let out;
    try {
      out = await this.ocr(file);
      this.ocrProblem = '';
    } catch (err) {
      this.ocrProblem = err.message;
      this.seen.delete(name);
      return this.#failed(name, 'ocr-failed');
    }
    const at = new Date(this.now()).toISOString();
    let result;
    try {
      result = await this.onResult(out, { file: name, hash, at });
    } catch (err) {
      this.error = `Couldn't save what was read from ${name}: ${err.message}`;
      this.seen.delete(name);
      return this.#failed(name, 'save-failed');
    }
    this.counts.read++;
    if (result === 'saved') this.counts.saved++;
    else if (result === 'review') this.counts.review++;
    else this.counts.notShop++;
    this.last = { file: name, at, result };
    this.hashes.add(hash);
    await this.processed.mutate((d) => {
      d.files.push({ hash, file: name.slice(0, 200), at, result });
      if (d.files.length > PROCESSED_CAP) d.files.splice(0, d.files.length - PROCESSED_CAP);
    }).catch(() => {});
    return result;
  }

  #failed(name, why) {
    const n = (this.tries.get(name) ?? 0) + 1;
    this.tries.set(name, n);
    this.counts.failed++;
    if (n >= MAX_TRIES) this.seen.set(name, 'gave-up');
    return why;
  }

  status() {
    return {
      watching: this.watching,
      folder: this.folder,
      since: this.since ? new Date(this.since).toISOString() : null,
      counts: { ...this.counts },
      last: this.last,
      error: this.error,
      ocrProblem: this.ocrProblem,
      processed: this.processed.data.files.length,
    };
  }
}

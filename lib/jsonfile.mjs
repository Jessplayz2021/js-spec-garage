// Small JSON files under data/ (telemetry, ordinals, parts seen in screenshots, ...).
// Writes are atomic: write a temp file, then rename it over the old one. On Windows a rename can
// fail for a moment with EPERM, EBUSY or EACCES while a virus scanner or an indexer has the file
// open, so the rename is retried a few times before giving up. Writes to one file are queued.

import fs from 'node:fs/promises';
import path from 'node:path';

export const RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let tmpCount = 0;

/** rename(from, to), retried on EPERM/EBUSY/EACCES. `rename` and `pause` are injectable for tests. */
export async function renameWithRetry(from, to, { tries = 6, delayMs = 40, rename = fs.rename, pause = wait } = {}) {
  for (let i = 1; ; i++) {
    try {
      return await rename(from, to);
    } catch (err) {
      if (!RETRY_CODES.has(err.code) || i >= tries) throw err;
      await pause(delayMs * i);
    }
  }
}

/** Write JSON atomically. The temp file is removed if anything goes wrong. */
export async function saveJsonAtomic(file, data, opts = {}) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${++tmpCount}.tmp`;
  try {
    await fs.writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`);
    await renameWithRetry(tmp, file, opts);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

/**
 * Read a JSON object. A missing file gives `fallback()`. A broken file is never overwritten:
 * it is kept as <name>.broken-<time>.json and a fresh `fallback()` is used, with `problem` set.
 */
export async function loadJson(file, fallback) {
  try {
    const raw = JSON.parse((await fs.readFile(file, 'utf8')).replace(/^﻿/, ''));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('not a JSON object');
    return { data: raw, problem: '' };
  } catch (err) {
    if (err.code === 'ENOENT') return { data: fallback(), problem: '' };
    const keep = `${file.replace(/\.json$/i, '')}.broken-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    await fs.rename(file, keep).catch(() => {});
    return { data: fallback(), problem: `${path.basename(file)} could not be read (${err.message}); it was kept as ${path.basename(keep)}.` };
  }
}

/**
 * One JSON file with a write queue. `mutate(fn)` works on a copy and only replaces memory once
 * the file is on disk, like lib/store.mjs.
 */
export class JsonFile {
  constructor(file, fallback, { normalise = (d) => d } = {}) {
    this.file = path.resolve(file);
    this.fallback = fallback;
    this.normalise = normalise;
    this.data = normalise(fallback());
    this.problem = '';
    this.queue = Promise.resolve();
  }

  async load() {
    const { data, problem } = await loadJson(this.file, this.fallback);
    this.data = this.normalise(data);
    this.problem = problem;
    return this;
  }

  mutate(fn) {
    const next = this.queue.then(async () => {
      const copy = structuredClone(this.data);
      const result = await fn(copy);
      await saveJsonAtomic(this.file, copy);
      this.data = copy;
      return result;
    });
    this.queue = next.catch(() => {});
    return next;
  }
}

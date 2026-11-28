// Seeded randomness. Same seed in, same deal out - on any machine, in Node or the browser.
//
//   hashString: cyrb53-style string hash folded to 32 bits (stable across platforms)
//   mulberry32: tiny, fast, well-mixed 32-bit PRNG. Plenty for dealing cards.

export function hashString(text) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  const s = String(text);
  for (let i = 0; i < s.length; i++) {
    const ch = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h1 ^ h2) >>> 0;
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createRng(seed) {
  const next = mulberry32(seed);
  const rng = {
    next,
    /** Whole number from lo to hi, both included. */
    int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
    range: (lo, hi) => lo + next() * (hi - lo),
    pick: (list) => list[Math.floor(next() * list.length)],
    /** Pick with weights (all >= 0). */
    weighted(list, weightOf) {
      const total = list.reduce((s, x) => s + weightOf(x), 0);
      let r = next() * total;
      for (const x of list) {
        r -= weightOf(x);
        if (r < 0) return x;
      }
      return list[list.length - 1];
    },
    /** A shuffled copy (Fisher-Yates). */
    shuffle(list) {
      const out = list.slice();
      for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
      }
      return out;
    },
  };
  return rng;
}

export const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

/** The daily seed: everyone with the same board gets the same deal on the same date. */
export function dailySeed(date) {
  if (!isDate(date)) throw new Error('Daily seed needs a YYYY-MM-DD date.');
  return hashString(`js-spec-garage:daily:${date}`);
}

/** Local calendar date as YYYY-MM-DD. */
export function localDate(d = new Date()) {
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

export function randomSeed() {
  if (globalThis.crypto?.getRandomValues) return globalThis.crypto.getRandomValues(new Uint32Array(1))[0];
  return Math.floor(Math.random() * 2 ** 32);
}

export const isSeed = (n) => Number.isInteger(n) && n >= 0 && n < 2 ** 32;

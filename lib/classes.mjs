// PI classes and the one "physics" curve the game leans on. Shared by the server and the browser.

// Same bands as the Matsumi board (S1 tops out at 800, S2 at 900, R at 998, X is 999).
export const CLASS_BANDS = [
  { cls: 'D', min: 100, max: 400 },
  { cls: 'C', min: 401, max: 500 },
  { cls: 'B', min: 501, max: 600 },
  { cls: 'A', min: 601, max: 700 },
  { cls: 'S1', min: 701, max: 800 },
  { cls: 'S2', min: 801, max: 900 },
  { cls: 'R', min: 901, max: 998 },
  { cls: 'X', min: 999, max: 999 },
];
export const CLASSES = CLASS_BANDS.map((b) => b.cls);

export function classForPi(pi) {
  if (!Number.isFinite(pi)) return '';
  if (pi >= 999) return 'X';
  if (pi > 900) return 'R';
  if (pi > 800) return 'S2';
  if (pi > 700) return 'S1';
  if (pi > 600) return 'A';
  if (pi > 500) return 'B';
  if (pi > 400) return 'C';
  return 'D';
}

export const bandFor = (cls) => CLASS_BANDS.find((b) => b.cls === cls) ?? null;

/** 0 for D-A, then S1 1, S2 2, R 3, X 4. Used to scale how much aero and drivetrain matter. */
export function tierOf(pi) {
  const cls = classForPi(pi);
  return Math.max(0, ['A', 'S1', 'S2', 'R', 'X'].indexOf(cls));
}

/**
 * The power-to-weight a "typical" build carries at a given PI, in hp per tonne.
 *   expectedPW(pi) = 35 × e^(pi / 320)
 * D 376 ≈ 113 hp/t · A 650 ≈ 266 · S1 780 ≈ 400 · S2 850 ≈ 500 · R 920 ≈ 620 · X 999 ≈ 795.
 * Matsumi has no power data, so this is a documented prior, not something fitted.
 */
export const expectedPW = (pi) => 35 * Math.exp(pi / 320);

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

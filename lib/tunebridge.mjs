// Borrow the starting-tune maths from JS SPEC // TUNE without copying it.
//
// Tune's lib/tune.mjs is pure functions, so Garage imports it straight from Tune's folder
// (a js-spec-tune folder next to this app's by default; GARAGE_TUNE_LIB or "tuneLib" in
// garage.local.json overrides the path). If it isn't there, the game carries on and says so.
// Tune is never modified.

import path from 'node:path';
import fs from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const DEFAULT_TUNE_LIB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'js-spec-tune', 'lib', 'tune.mjs');
export const DEFAULT_TUNE_URL = 'http://127.0.0.1:4181';
export const TUNE_MISSING = 'Tune not found; open JS SPEC // TUNE';

/** Never throws. { available, lib, reason, file } */
export async function loadTuneLib(file = DEFAULT_TUNE_LIB) {
  try {
    await fs.access(file);
  } catch {
    return { available: false, lib: null, reason: TUNE_MISSING, file };
  }
  try {
    const lib = await import(pathToFileURL(path.resolve(file)).href);
    if (typeof lib.tuneFor !== 'function') return { available: false, lib: null, reason: `${TUNE_MISSING} (that file has no tuneFor).`, file };
    return { available: true, lib, reason: '', file };
  } catch (err) {
    return { available: false, lib: null, reason: `${TUNE_MISSING} (it failed to load: ${err.message}).`, file };
  }
}

const TUNE_AERO = { none: 'none', front: 'front', rear: 'rear', full: 'both' };

/** The car, in Tune's own input shape, for a Garage build. */
export function tuneInputFor(draft) {
  const b = draft.build;
  return {
    name: draft.car.car,
    units: 'metric',
    weight: Math.min(4000, Math.max(400, b.kg)),
    frontPct: b.frontPct,
    powerHp: Math.min(3000, Math.max(30, b.hp)),
    drivetrain: b.drivetrain,
    aspiration: b.aspiration === 'na' ? 'na' : b.aspiration,
    compound: b.compound,
    tyreWidthF: b.widths.front,
    tyreWidthR: b.widths.rear,
    piClass: b.piClass,
    aero: TUNE_AERO[b.aero] ?? 'none',
    use: 'road',
    stockFinal: 3.5,
  };
}

/** A plain, printable tune sheet: sections of { label, value, range, why }. Throws on bad input. */
export function tuneSheet(tune, draft, style = 'js') {
  const input = tuneInputFor(draft);
  const { car, tune: t } = tune.tuneFor(input, style, []);
  const fmt = typeof tune.formatValue === 'function' ? tune.formatValue : (it, v = it.value) => (v === null ? '—' : String(v));
  const sections = t.sections.map((s) => ({
    title: s.title,
    rows: s.keys.map((k) => {
      const it = t.items[k];
      return {
        label: it.label,
        value: fmt(it),
        range: it.na ? '' : `${fmt(it, it.lo)} – ${fmt(it, it.hi)}`,
        why: it.why,
      };
    }),
  }));
  return {
    style,
    input,
    car: { weight: car.weight, frontPct: car.frontPct, powerHp: car.powerHp, drivetrain: car.drivetrain, piClass: car.piClass, compound: car.compound, aero: car.aero },
    sections,
    notes: t.notes ?? [],
    gearing: t.gearing ?? null,
  };
}

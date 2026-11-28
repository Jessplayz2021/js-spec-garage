// Stock specs: what a car is like before any upgrades, as the game's car menu shows it.
// One entry per car: stock class, stock PI and drivetrain, plus power and weight if you know them.
// Pure and shared by the server (which stores them in data/garage.json) and the browser form.

import { classForPi, CLASSES } from './classes.mjs';

export const DRIVETRAIN_CHOICES = ['RWD', 'AWD', 'FWD'];
export const specKey = (name) => String(name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

const blank = (v) => v === undefined || v === null || String(v).trim() === '';
const whole = (v) => (typeof v === 'number' ? v : /^\s*\d+\s*$/.test(String(v)) ? Number(v) : NaN);

/**
 * Check one stock-spec form. Returns { ok: true, key, spec } or { ok: false, field, error }.
 *   car          1-120 characters
 *   stockPi      a whole number from 100 to 999
 *   stockClass   optional; when given it must be the class that PI is in (650 is A, not S1)
 *   drivetrain   RWD, AWD or FWD
 *   hp, kg       optional: 30-3,000 hp and 400-5,000 kg
 */
export function validateStockSpec(input) {
  const bad = (field, error) => ({ ok: false, field, error });
  const car = String(input?.car ?? '').trim().replace(/\s+/g, ' ');
  if (!car) return bad('car', 'Which car is it?');
  if (car.length > 120) return bad('car', 'That car name is too long (120 characters max).');
  const pi = whole(input?.stockPi);
  if (!Number.isInteger(pi) || pi < 100 || pi > 999) return bad('stockPi', 'Stock PI is a whole number from 100 to 999.');
  const cls = classForPi(pi);
  if (!blank(input?.stockClass)) {
    const given = String(input.stockClass).trim().toUpperCase();
    if (!CLASSES.includes(given)) return bad('stockClass', 'Class is one of D, C, B, A, S1, S2, R or X.');
    if (given !== cls) return bad('stockClass', `${pi} PI is class ${cls}, not ${given}. Check both numbers in the car menu.`);
  }
  const drivetrain = String(input?.drivetrain ?? '').trim().toUpperCase();
  if (!DRIVETRAIN_CHOICES.includes(drivetrain)) return bad('drivetrain', 'Pick RWD, AWD or FWD.');
  let hp = null;
  if (!blank(input?.hp)) {
    hp = whole(input.hp);
    if (!Number.isInteger(hp) || hp < 30 || hp > 3000) return bad('hp', 'Power is a whole number of hp from 30 to 3,000 (or leave it blank).');
  }
  let kg = null;
  if (!blank(input?.kg)) {
    kg = whole(input.kg);
    if (!Number.isInteger(kg) || kg < 400 || kg > 5000) return bad('kg', 'Weight is a whole number of kg from 400 to 5,000 (or leave it blank).');
  }
  return { ok: true, key: specKey(car), spec: { car, stockPi: pi, stockClass: cls, drivetrain, hp, kg } };
}

// OCR-like text for FH6 upgrade-shop screenshots, built from the 2017 Ferrari J50 rows in
// js-spec-idm#32. Text only: no real screenshots are kept in this repo.
//
// Positions are on a 1920x1080 screen, laid out the way the upgrade shop is described: the stock
// class, PI and car at the top left, the highlighted part and its price on one row (the yellow
// bar), the PI box to its right and the effect just below. Each screen also has distractors:
// the credits balance at the top right, another part tile with its own price, the stat panel
// and the button hints. `screen` text is what Windows OCR might return, slips included ("Sl" for
// "S1", a cut-off "IFT TIME", a "−" minus sign).

/** expected = the #32 values; on = what the screen says. */
export const J50_SCREENS = [
  { on: { part: 'Race Intake', price: 'CR 1,800', pi: 'S1 775', effect: 'POWER +18 hp' }, expected: { part: 'Intake', level: 'Race', priceCr: 1800, effect: { hp: 18 }, piAfter: 775 } },
  { on: { part: 'Race Fuel System', price: 'CR 2,200', pi: 'S1 776', effect: 'POWER +27 hp' }, expected: { part: 'Fuel System', level: 'Race', priceCr: 2200, effect: { hp: 27 }, piAfter: 776 } },
  { on: { part: 'Race Ignition', price: 'CR 1,950', pi: 'Sl 775', effect: 'POWER +22 hp' }, expected: { part: 'Ignition', level: 'Race', priceCr: 1950, effect: { hp: 22 }, piAfter: 775 } },
  { on: { part: 'Race Exhaust', price: 'CR 2,050', pi: 'S1 778', effect: 'POWER +31 hp' }, expected: { part: 'Exhaust', level: 'Race', priceCr: 2050, effect: { hp: 31 }, piAfter: 778 } },
  { on: { part: 'Race Valves', price: 'CR 4,8OO', pi: 'S1 775', effect: 'POWER +21 hp' }, expected: { part: 'Valves', level: 'Race', priceCr: 4800, effect: { hp: 21 }, piAfter: 775 } },
  { on: { part: 'Race Twin Turbo', price: 'CR 5,400', pi: 'S1 782', effect: 'POWER +74 hp' }, expected: { part: 'Twin Turbo', level: 'Race', priceCr: 5400, effect: { hp: 74 }, piAfter: 782 } },
  { on: { part: 'Race Intercooler', price: 'CR 2,200', pi: 'S1 773', effect: 'POWER +12 hp' }, expected: { part: 'Intercooler', level: 'Race', priceCr: 2200, effect: { hp: 12 }, piAfter: 773 } },
  { on: { part: 'Race Flywheel', price: 'CR 2,400', pi: 'S1 772', effect: 'WEIGHT -2 kg' }, expected: { part: 'Flywheel', level: 'Race', priceCr: 2400, effect: { kg: -2 }, piAfter: 772 } },
  { on: { part: 'Race Weight Reduction', price: 'CR 2,350', pi: 'S1 796', effect: 'Weight -241 kg' }, expected: { part: 'Weight Reduction', level: 'Race', priceCr: 2350, effect: { kg: -241 }, piAfter: 796 } },
  { on: { part: 'Race Front Anti-roll Bars', price: 'CR 1,900', pi: 'S1 772', effect: null }, expected: { part: 'Front Anti-roll Bars', level: 'Race', priceCr: 1900, effect: null, piAfter: 772 } },
  { on: { part: 'Race Springs & Dampers', price: 'CR 2,050', pi: 'S1 772', effect: 'RIDE HEIGHT -1.7 cm' }, expected: { part: 'Springs & Dampers', level: 'Race', priceCr: 2050, effect: { cm: -1.7 }, piAfter: 772 } },
  { on: { part: 'Race Clutch', price: 'CR 2,250', pi: 'S1 772', effect: 'SHIFT TIME +0.00 s' }, expected: { part: 'Clutch', level: 'Race', priceCr: 2250, effect: { s: 0 }, piAfter: 772 } },
  { on: { part: 'Race Transmission', price: 'CR 2,400', pi: 'S1 772', effect: 'IFT TIME -0.04s' }, expected: { part: 'Transmission', level: 'Race', priceCr: 2400, effect: { s: -0.04 }, piAfter: 772 } },
  { on: { part: 'Race Driveline', price: 'CR 2,100', pi: 'S1 772', effect: 'WEIGHT −2.4 kg' }, expected: { part: 'Driveline', level: 'Race', priceCr: 2100, effect: { kg: -2.4 }, piAfter: 772 } },
  { on: { part: 'Race Diff', price: 'CR 2,250', pi: 'S1 772', effect: null }, expected: { part: 'Diff', level: 'Race', priceCr: 2250, effect: null, piAfter: 772 } },
  { on: { part: 'Semi-Slick Race Tyre Compound', price: 'CR 10,000', pi: 'S1 788', effect: 'GRIP +0.07' }, expected: { part: 'Race Tyre Compound', level: 'Semi-Slick', priceCr: 10000, effect: { grip: 0.07 }, piAfter: 788 } },
  { on: { part: '275 mm Front Tyre Width', price: 'CR 2,800', pi: 'S1 776', effect: null }, expected: { part: 'Front Tyre Width', level: '275 mm', priceCr: 2800, effect: null, piAfter: 776 } },
  { on: { part: '335mm Rear Tyre Width', price: 'CR 4,000', pi: 'S1 777', effect: null }, expected: { part: 'Rear Tyre Width', level: '335 mm', priceCr: 4000, effect: null, piAfter: 777 } },
  { on: { part: 'Upgraded Front Track Width', price: 'CR 300', pi: 'S1 772', effect: null }, expected: { part: 'Front Track Width', level: 'Upgraded', priceCr: 300, effect: null, piAfter: 772 } },
  { on: { part: 'Upgraded Rear Track Width', price: 'CR 300', pi: 'S1 772', effect: null }, expected: { part: 'Rear Track Width', level: 'Upgraded', priceCr: 300, effect: null, piAfter: 772 } },
  { on: { part: 'Engine Swap: 6.3L V12 Hybrid', price: 'CR 77,500', pi: 'S2 808', effect: 'POWER +355 hp' }, expected: { part: 'Engine Swap: 6.3L V12 Hybrid', level: '', priceCr: 77500, effect: { hp: 355 }, piAfter: 808, classAfter: 'S2' } },
  { on: { part: 'AWD Drivetrain', price: 'CR 10,000', pi: 'S1 778', effect: null }, expected: { part: 'Drivetrain', level: 'AWD', priceCr: 10000, effect: null, piAfter: 778 } },
];

const line = (text, x, y, w = Math.max(40, text.length * 13), h = 28) => ({ text, x, y, w, h });

/**
 * One screen's OCR output.
 *   header: 'split' (class+PI and car as two lines), 'merged' (one line), 'badge' (class and PI apart) or 'none'
 *   bar:    'split' (part and price as two lines) or 'merged' (one line)
 *   piBox:  'same-row' (default), 'badge' (class and number as two lines), 'none'
 *   tiles:  extra part tiles with prices (no PI box on their row)
 */
export function screen(on, { header = 'split', bar = 'split', piBox = 'same-row', tiles = 1, stockText = 'S1 772', car = '2017 Ferrari J50', extra = [] } = {}) {
  const lines = [];
  if (header === 'split') lines.push(line(stockText, 40, 40, 110), line(car, 165, 40));
  else if (header === 'merged') lines.push(line(`${stockText.replace('S1', 'Sl')} ${car}`, 40, 40, 410));
  else if (header === 'badge') lines.push(line(stockText.split(' ')[0], 40, 40, 34), line(stockText.split(' ')[1], 80, 40, 52), line(car, 150, 40));
  lines.push(line('CR 3,456,789', 1640, 40, 200));
  lines.push(line('UPGRADES', 40, 130, 160));
  const others = ['Sport Intake', 'Street Exhaust', 'Sport Valves'];
  for (let i = 0; i < tiles; i++) lines.push(line(others[i % others.length], 120, 520 - 60 * i, 200), line(`CR ${900 + i * 100}`, 700, 520 - 60 * i, 110));
  if (bar === 'merged') lines.push(line(`${on.part} ${on.price}`, 120, 650, 700));
  else lines.push(line(on.part, 120, 650), line(on.price, 700, 652, 150));
  if (piBox === 'same-row') lines.push(line(on.pi, 1050, 652, 112));
  else if (piBox === 'badge') lines.push(line(on.pi.split(' ')[0], 1050, 652, 34), line(on.pi.split(' ')[1], 1092, 652, 52));
  if (on.effect) lines.push(line(on.effect, 120, 730, 260, 34));
  lines.push(line('SPEED', 1500, 300, 80), line('8.5', 1700, 300, 40), line('HANDLING', 1500, 340, 120), line('6.7', 1700, 340, 40), line('ACCELERATION', 1500, 380, 170), line('6.8', 1700, 380, 40));
  lines.push(line('Enter Select', 40, 1030, 150), line('Esc Back', 260, 1030, 110));
  lines.push(...extra);
  return { width: 1920, height: 1080, language: 'en-GB', lines };
}

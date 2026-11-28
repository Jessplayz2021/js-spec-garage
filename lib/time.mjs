// Lap-time parsing and formatting, copied from JS SPEC // MATSUMI so times read the same in both apps.
// Shared by the server and the browser, so no Node imports.
//
// Accepts everything the old spreadsheet threw at us:
//   "1:48.180"   minutes:seconds.millis
//   "2.23.792"   dots instead of a colon (typo-proof)
//   " 2:20.780"  stray spaces
//   "139.99"     plain seconds
//   0.0016457    Excel duration (fraction of a day)

const DAY_MS = 86_400_000;

export function parseTime(input) {
  if (input == null) return null;
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || input <= 0) return null;
    // Excel keeps durations as a fraction of a day. Nobody does Matsumi in under a second.
    const ms = input < 1 ? input * DAY_MS : input * 1000;
    return Math.round(ms);
  }
  const s = String(input).trim().replace(/,/g, '.');
  if (!s) return null;
  if (/^\d*\.?\d+(e[-+]?\d+)?$/i.test(s)) return parseTime(Number(s));

  // m:ss[.mmm] first (the normal case), then h:mm:ss[.mmm]; ":" or "." between parts.
  let h = '0', min, sec, frac;
  const short = /^(\d+)[:.](\d{1,2})(?:[.:](\d{1,3}))?$/.exec(s);
  const long = !short && /^(\d+)[:.](\d{1,2})[:.](\d{1,2})(?:[.:](\d{1,3}))?$/.exec(s);
  if (short) [, min, sec, frac] = short;
  else if (long) [, h, min, sec, frac] = long;
  else return null;
  if (Number(sec) > 59 || (long && Number(min) > 59)) return null;
  const ms = Number((frac ?? '0').padEnd(3, '0'));
  const total = ((Number(h) * 60 + Number(min)) * 60 + Number(sec)) * 1000 + ms;
  return total > 0 ? total : null;
}

export function formatTime(ms) {
  if (!Number.isFinite(ms)) return '—';
  const total = Math.round(ms);
  const minutes = Math.floor(total / 60_000);
  const seconds = Math.floor((total % 60_000) / 1000);
  const millis = total % 1000;
  return `${minutes}:${String(seconds).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

// "+1.234" under a minute, "+1:02.345" above it. Zero gap shows as "—".
export function formatGap(ms) {
  if (!Number.isFinite(ms)) return '—';
  if (Math.round(ms) === 0) return '—';
  const sign = ms < 0 ? '−' : '+';
  const abs = Math.abs(Math.round(ms));
  if (abs < 60_000) return `${sign}${(abs / 1000).toFixed(3)}`;
  return `${sign}${formatTime(abs)}`;
}

export function formatSeconds(ms) {
  return Number.isFinite(ms) ? `${(ms / 1000).toFixed(3)}s` : '—';
}

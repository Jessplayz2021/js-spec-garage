// Scoring a real run, achievements, streaks and the share card. Pure, shared with the browser.

import { formatTime } from './time.mjs';

export const BULLSEYE_MS = 250;
export const GHOST_MS = 2000;
export const SANDBAG_MS = 3000;
export const OVERKILL_PI = 75;

/**
 * Score the real run against the prediction.
 *   delta     real − predicted (negative = you beat it)
 *   accuracy  100 at dead on, 0 at two bands off
 *   grade     BULLSEYE (≤ 0.25 s) · IN THE BAND · CLOSE (≤ 2 bands) · WAY OFF
 *   points    accuracy + 100 for beating it + 1 per 10 ms beaten (max 200) + 50 JS Spec + up to 50 for budget left
 */
export function scoreRun({ predictedMs, bandMs, realMs, js = false, budgetLeftFrac = 0 }) {
  const deltaMs = realMs - predictedMs;
  const off = Math.abs(deltaMs);
  const accuracy = Math.round(100 * Math.max(0, 1 - off / (2 * bandMs)));
  const grade = off <= BULLSEYE_MS ? 'BULLSEYE' : off <= bandMs ? 'IN THE BAND' : off <= 2 * bandMs ? 'CLOSE' : 'WAY OFF';
  const beat = deltaMs < 0;
  const points = accuracy + (beat ? 100 + Math.min(200, Math.round(-deltaMs / 10)) : 0) + (js ? 50 : 0) + Math.round(Math.max(0, Math.min(1, budgetLeftFrac)) * 50);
  return { deltaMs, beat, accuracy, grade, points, inBand: off <= bandMs };
}

/** Current and best run of beaten predictions, over finished drafts in the order they finished. */
export function streaks(drafts) {
  const done = drafts.filter((d) => d.result).sort((a, b) => String(a.result.at).localeCompare(String(b.result.at)));
  let current = 0;
  let best = 0;
  for (const d of done) {
    current = d.result.beat ? current + 1 : 0;
    best = Math.max(best, current);
  }
  return { current, best };
}

export const ACHIEVEMENTS = [
  { id: 'first-run', icon: '🏁', title: 'Off the line', how: 'Log your first real run.' },
  { id: 'front-grip', icon: '🎯', title: 'Front grip, rear problems', how: 'Beat the prediction with a JS Spec build.' },
  { id: 'grandpa-alfa', icon: '👴', title: 'Grandpa Alfa energy', how: 'Beat the prediction in an Alfa, or anything built before 2000.' },
  { id: 'budget-wizard', icon: '🧙', title: 'Budget wizard', how: 'Beat the prediction having spent under 20% of the budget.' },
  { id: 'ghost-787b', icon: '👻', title: 'Ghost of the 787B', how: 'Run within 2 seconds of the board record (or beat it).' },
  { id: 'sandbagger', icon: '🐢', title: 'Sandbagger', how: 'Finish at least 3 seconds (or two bands) slower than predicted.' },
  { id: 'bullseye', icon: '🔮', title: 'Called it', how: 'Land within 0.25 s of the prediction.' },
  { id: 'benchmark', icon: '👑', title: 'New class benchmark', how: 'Go faster than every run in your class on the board.' },
  { id: 'pi-miser', icon: '🪙', title: 'PI miser', how: 'Beat the prediction with 20+ PI left under the cap.' },
  { id: 'hat-trick', icon: '🔥', title: 'Hat-trick', how: 'Beat the prediction three drafts in a row.' },
  { id: 'daily-driver', icon: '📅', title: 'Daily driver', how: 'Finish a daily draft.' },
  { id: 'rear-problems', icon: '🌀', title: 'Rear problems (the bad kind)', how: 'Run a build with rotation 5 or more. And live.' },
  // Re-spec only
  { id: 'detuned', icon: '🪛', title: 'Detuned and still dangerous', how: 'Take a build down a class in a re-spec and still beat the prediction.' },
  { id: 'overkill', icon: '💥', title: 'Overkill', how: `Push a build up ${OVERKILL_PI}+ PI in a re-spec and run it.` },
  { id: 'surgeon', icon: '🩺', title: 'Surgeon', how: 'Land a re-spec exactly on its target PI and inside the band.' },
];

const isOld = (draft) => /alfa/i.test(draft.car.car) || (Number.isFinite(draft.car.year) && draft.car.year < 2000);

/**
 * Which achievements this result earns.
 *   draft         the saved draft (car, build, prediction, budget, mode, game)
 *   score         from scoreRun
 *   realMs        the real time
 *   board         { recordMs, classBestMs } from the real Matsumi board (null when unknown)
 *   streak        the streak *including* this result
 *   priorResults  how many results existed before this one
 */
export function earnedAchievements({ draft, score, realMs, board = {}, streak = 0, priorResults = 0 }) {
  const out = [];
  const b = draft.build;
  const spentFrac = draft.budget > 0 ? b.credits / draft.budget : 1;
  if (priorResults === 0) out.push('first-run');
  if (score.beat && b.js) out.push('front-grip');
  if (score.beat && isOld(draft)) out.push('grandpa-alfa');
  if (score.beat && spentFrac < 0.2) out.push('budget-wizard');
  if (Number.isFinite(board.recordMs) && realMs <= board.recordMs + GHOST_MS) out.push('ghost-787b');
  if (score.deltaMs >= Math.max(SANDBAG_MS, 2 * draft.prediction.bandMs)) out.push('sandbagger');
  if (Math.abs(score.deltaMs) <= BULLSEYE_MS) out.push('bullseye');
  if (Number.isFinite(board.classBestMs) && realMs < board.classBestMs) out.push('benchmark');
  if (score.beat && b.capPi - b.pi >= 20) out.push('pi-miser');
  if (streak >= 3) out.push('hat-trick');
  if (draft.mode === 'daily') out.push('daily-driver');
  if (b.rotation >= 5) out.push('rear-problems');
  const target = draft.game === 'respec' ? draft.car?.target : null;
  if (target?.dir === 'down' && score.beat) out.push('detuned');
  if (target?.dir === 'up' && Number(b.piChange) >= OVERKILL_PI) out.push('overkill');
  if (target && b.pi === target.pi && score.inBand) out.push('surgeon');
  return out;
}

const signed = (ms) => `${ms < 0 ? '−' : '+'}${(Math.abs(ms) / 1000).toFixed(3)}s`;
export const formatDelta = signed;
export const GAME_LABEL = { respec: 'Re-spec', stock: 'From stock' };

/** A short text card for sending to a mate. */
export function shareCard(draft, { streak = 0 } = {}) {
  const b = draft.build;
  const p = draft.prediction;
  const respec = draft.game === 'respec' && p.anchored;
  const lines = [
    `🏁 JS SPEC // GARAGE DRAFT · ${draft.mode === 'daily' ? `Daily ${draft.date}` : 'Free draft'}${GAME_LABEL[draft.game] ? ` · ${GAME_LABEL[draft.game]}` : ''}`,
    `🚗 ${draft.car.car} · ${respec ? `${draft.car.currentClass} ${draft.car.currentPi} → ` : ''}${b.piClass} ${b.pi} · ${b.drivetrain}${b.js ? ' · JS Spec ✅' : ''}`,
    `🔮 Predicted ${formatTime(p.ms)} ±${(p.bandMs / 1000).toFixed(1)}s${respec ? ` (real ${formatTime(p.realMs)} at ${draft.car.currentPi})` : ''}`,
  ];
  if (draft.result) {
    const r = draft.result;
    lines.push(`⏱️ Real ${formatTime(r.realMs)} (${signed(r.deltaMs)}) ${r.beat ? '✅ beat it' : '❌'} · ${r.grade}`);
    lines.push(`📊 #${r.placement.overall} overall · #${r.placement.classPos} in ${r.placement.cls}${streak > 1 ? ` · 🔥 streak ${streak}` : ''}`);
    const names = (r.achievements ?? []).map((id) => ACHIEVEMENTS.find((a) => a.id === id)).filter(Boolean);
    if (names.length) lines.push(`🏆 ${names.map((a) => a.title).join(' · ')}`);
  } else {
    lines.push(`📊 Would land #${draft.placement.overall} overall · #${draft.placement.classPos} in ${draft.placement.cls}`);
  }
  lines.push('Front grip. Rear problems.');
  return lines.join('\n');
}

/** Small summary for the hub: { drafts, bestBeat, streak } plus generic hub fields. */
export function summary(drafts) {
  const done = drafts.filter((d) => d.result);
  const beats = done.filter((d) => d.result.beat).map((d) => d.result.deltaMs);
  const best = beats.length ? Math.min(...beats) : null;
  const { current, best: bestStreak } = streaks(drafts);
  const bestBeat = best === null ? null : `-${(Math.abs(best) / 1000).toFixed(3)}s`;
  return {
    drafts: drafts.length,
    finished: done.length,
    bestBeat,
    streak: current,
    bestStreak,
    headline: drafts.length ? `${done.length}/${drafts.length} drafts run${current > 1 ? ` · ${current} in a row` : ''}` : 'No drafts yet',
    items: [
      { label: 'Drafts', value: String(drafts.length) },
      { label: 'Best beat', value: bestBeat ?? '—' },
      { label: 'Streak', value: String(current) },
    ],
  };
}

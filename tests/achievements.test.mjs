// Scoring, streaks, achievements, the share card and the hub summary.
import './fixtures/no-real-apps.mjs'; // never a real app or the internet
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { scoreRun, streaks, earnedAchievements, shareCard, summary, ACHIEVEMENTS } from '../lib/achievements.mjs';

const draft = (over = {}) => ({
  id: 'd1',
  mode: 'free',
  date: '2026-11-28',
  budget: 40_000,
  car: { car: '2015 Corvette Z06', year: 2015 },
  build: { credits: 20_000, pi: 790, capPi: 800, js: false, rotation: 2, piClass: 'S1', drivetrain: 'RWD' },
  prediction: { ms: 145_000, bandMs: 2_000 },
  placement: { overall: 60, classPos: 10, cls: 'S1' },
  ...over,
  build: { credits: 20_000, pi: 790, capPi: 800, js: false, rotation: 2, piClass: 'S1', drivetrain: 'RWD', ...over.build },
});

const earn = (d, realMs, extra = {}) => {
  const score = scoreRun({ predictedMs: d.prediction.ms, bandMs: d.prediction.bandMs, realMs, js: d.build.js });
  return earnedAchievements({ draft: d, score, realMs, priorResults: 5, ...extra });
};

test('scoreRun: delta, beat, grade and accuracy', () => {
  const s = scoreRun({ predictedMs: 140_000, bandMs: 2_000, realMs: 139_000 });
  assert.equal(s.deltaMs, -1_000);
  assert.equal(s.beat, true);
  assert.equal(s.grade, 'IN THE BAND');
  assert.equal(s.accuracy, 75);
  assert.equal(scoreRun({ predictedMs: 140_000, bandMs: 2_000, realMs: 140_200 }).grade, 'BULLSEYE');
  assert.equal(scoreRun({ predictedMs: 140_000, bandMs: 2_000, realMs: 143_000 }).grade, 'CLOSE');
  const way = scoreRun({ predictedMs: 140_000, bandMs: 2_000, realMs: 150_000 });
  assert.equal(way.grade, 'WAY OFF');
  assert.equal(way.accuracy, 0);
  assert.equal(way.beat, false);
  // Points reward beating it, JS Spec and budget left.
  const plain = scoreRun({ predictedMs: 140_000, bandMs: 2_000, realMs: 139_000 }).points;
  assert.ok(scoreRun({ predictedMs: 140_000, bandMs: 2_000, realMs: 139_000, js: true }).points === plain + 50);
  assert.ok(scoreRun({ predictedMs: 140_000, bandMs: 2_000, realMs: 139_000, budgetLeftFrac: 1 }).points === plain + 50);
});

test('streaks count beaten predictions in finishing order', () => {
  const r = (at, beat) => ({ result: { at, beat } });
  assert.deepEqual(streaks([]), { current: 0, best: 0 });
  assert.deepEqual(streaks([r('3', true), r('1', true), r('2', false), r('4', true), { result: null }]), { current: 2, best: 2 });
  assert.deepEqual(streaks([r('1', true), r('2', true), r('3', true), r('4', false)]), { current: 0, best: 3 });
});

test('Front grip, rear problems: JS Spec build that beats the prediction', () => {
  assert.ok(earn(draft({ build: { js: true } }), 144_000).includes('front-grip'));
  assert.ok(!earn(draft({ build: { js: true } }), 146_000).includes('front-grip'));
  assert.ok(!earn(draft(), 144_000).includes('front-grip'));
});

test('Grandpa Alfa energy: an Alfa or a pre-2000 car that beats it', () => {
  assert.ok(earn(draft({ car: { car: '2017 Alfa Romeo Giulia Quadrifoglio', year: 2017 } }), 144_000).includes('grandpa-alfa'));
  assert.ok(earn(draft({ car: { car: '1997 BMW M3', year: 1997 } }), 144_000).includes('grandpa-alfa'));
  assert.ok(!earn(draft(), 144_000).includes('grandpa-alfa'));
  assert.ok(!earn(draft({ car: { car: '1997 BMW M3', year: 1997 } }), 146_000).includes('grandpa-alfa'));
});

test('Budget wizard: won with under 20% of the budget spent', () => {
  assert.ok(earn(draft({ build: { credits: 7_999 } }), 144_000).includes('budget-wizard'));
  assert.ok(!earn(draft({ build: { credits: 8_000 } }), 144_000).includes('budget-wizard'));
  assert.ok(!earn(draft({ build: { credits: 1_000 } }), 146_000).includes('budget-wizard'), 'must win');
});

test('Ghost of the 787B: within 2 s of the board record', () => {
  const board = { recordMs: 108_180 };
  assert.ok(earn(draft({ prediction: { ms: 110_000, bandMs: 2_000 } }), 110_180, { board }).includes('ghost-787b'));
  assert.ok(!earn(draft({ prediction: { ms: 110_000, bandMs: 2_000 } }), 110_181, { board }).includes('ghost-787b'));
  assert.ok(!earn(draft(), 110_000).includes('ghost-787b'), 'no board, no ghost');
});

test('Sandbagger: a lot slower than predicted', () => {
  assert.ok(earn(draft(), 149_000).includes('sandbagger')); // +4 s, band 2 s -> threshold 4 s
  assert.ok(!earn(draft(), 148_999).includes('sandbagger'));
  assert.ok(earn(draft({ prediction: { ms: 145_000, bandMs: 1_000 } }), 148_000).includes('sandbagger')); // floor 3 s
});

test('the rest: bullseye, benchmark, PI miser, hat-trick, daily, rear problems, first run', () => {
  assert.ok(earn(draft(), 145_100).includes('bullseye'));
  assert.ok(earn(draft(), 140_000, { board: { classBestMs: 142_583 } }).includes('benchmark'));
  assert.ok(earn(draft({ build: { pi: 780 } }), 144_000).includes('pi-miser'));
  assert.ok(!earn(draft({ build: { pi: 781 } }), 144_000).includes('pi-miser'));
  assert.ok(earn(draft(), 144_000, { streak: 3 }).includes('hat-trick'));
  assert.ok(earn(draft({ mode: 'daily' }), 150_000).includes('daily-driver'));
  assert.ok(earn(draft({ build: { rotation: 5 } }), 150_000).includes('rear-problems'));
  assert.ok(earn(draft(), 150_000, { priorResults: 0 }).includes('first-run'));
  assert.ok(!earn(draft(), 150_000).includes('first-run'));
  const ids = new Set(ACHIEVEMENTS.map((a) => a.id));
  assert.equal(ids.size, ACHIEVEMENTS.length);
  for (const a of ACHIEVEMENTS) assert.ok(a.title && a.how && a.icon);
});

test('share card: short, emoji, the key numbers', () => {
  const d = draft({ result: { realMs: 143_766, deltaMs: -1_234, beat: true, grade: 'IN THE BAND', placement: { overall: 55, classPos: 9, cls: 'S1' }, achievements: ['front-grip'] } });
  const text = shareCard(d, { streak: 3 });
  const lines = text.split('\n');
  assert.ok(lines.length <= 7);
  assert.match(text, /GARAGE DRAFT/);
  assert.match(text, /2:25\.000/);
  assert.match(text, /2:23\.766 \(−1\.234s\) ✅/);
  assert.match(text, /#55 overall · #9 in S1 · 🔥 streak 3/);
  assert.match(text, /Front grip, rear problems/);
  assert.match(shareCard(draft()), /Would land #60 overall/);
});

test('hub summary: drafts, best beat and streak', () => {
  assert.deepEqual(
    { drafts: summary([]).drafts, bestBeat: summary([]).bestBeat, streak: summary([]).streak },
    { drafts: 0, bestBeat: null, streak: 0 },
  );
  const s = summary([
    { result: { at: '1', beat: true, deltaMs: -500 } },
    { result: { at: '2', beat: true, deltaMs: -1234 } },
    { result: null },
  ]);
  assert.equal(s.drafts, 3);
  assert.equal(s.bestBeat, '-1.234s');
  assert.equal(s.streak, 2);
  assert.ok(Array.isArray(s.items) && s.items.length === 3);
});

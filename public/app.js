// JS SPEC // GARAGE DRAFT - browser app. No framework, no build step.
// Everything is built with createElement/textContent. There is no innerHTML anywhere, so
// nothing from your board (car names) or typed in can ever be read as markup.
import { resolveOptions, computeBuild, stockChoices, startChoices, limitsFor, lockProblem, partCost, aspirationLabel, JS_SPEC } from '/lib/garage.mjs';
import { formatTime, parseTime } from '/lib/time.mjs';
import { ACHIEVEMENTS, shareCard, formatDelta, GAME_LABEL, callRecord } from '/lib/achievements.mjs';
import { validateStockSpec, DRIVETRAIN_CHOICES } from '/lib/stockspecs.mjs';
import { makerOf, standLines } from '/lib/brands.mjs';
import { classForPi, CLASSES } from '/lib/classes.mjs';
import { localAppHref, tuneHref } from '/lib/links.mjs';
import { realPiState, applyRealPi, draftWithRealPi, lockInPi, checkChoiceReal, gapLine, REAL_PI_MIN, REAL_PI_MAX } from '/lib/realpi.mjs';
import { provenanceOf, carDataLine } from '/lib/verified.mjs';

// ---------- state ----------

const PLAY_KEY = 'js-spec-garage:play';
const GAME_KEY = 'js-spec-garage:game';
const OPTS_KEY = 'js-spec-garage:stock-opts';
const CAR_KEY = 'js-spec-garage:showroom';
/** The cars you can have on the turntable. Each has 36 pictures, one every 10 degrees (public/cars). */
const SHOWROOM = [
  { id: 'z-tune', name: 'Skyline GT-R Z-tune', short: 'Z-tune', paint: 'Midnight Purple III' },
  { id: 'm-spec', name: 'Skyline GT-R M-Spec', short: 'M-Spec', paint: 'Silica Breath' },
];
const NO_OPTS = { board: false, type: '', country: '', decade: '' };
const REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)');

const state = {
  status: null,
  game: 'respec', // respec | stock - the mode picker
  opts: { ...NO_OPTS }, // From-stock extras: board cars to fill in, and the filters
  facets: null, // FH6 filter choices, fetched when needed
  phase: 'lobby', // lobby | deal | build
  deal: null,
  played: null, // id of today's daily, when the deal is a played daily
  selected: -1,
  choices: stockChoices(),
  drafts: [],
  unlocked: {},
  summary: null,
  model: null,
  justLocked: null,
  justResult: null,
  busy: false,
  bench: null, // the game's PI for the build on the build screen (server copy, lib/realpi.mjs)
  offer: null, // "Use the game's PI (803)": a recent Data Out sighting, or null
  staleSeen: [], // readings this page has seen go out of date: stale sticks, even on the phone
};

const VIEWS = {
  play: { title: 'Draft', render: renderPlay },
  draft: { title: 'Draft', render: renderDraft },
  history: { title: 'History', render: renderHistory },
  trophies: { title: 'Trophies', render: renderTrophies },
  model: { title: 'About the model', render: renderModel },
  stock: { title: 'Stock specs', render: renderStock },
  settings: { title: 'Settings', render: renderSettings },
  telemetry: { title: 'Telemetry', render: renderTelemetry },
  parts: { title: 'Parts data', render: renderParts },
};

// ---------- helpers ----------

const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const SVG = 'http://www.w3.org/2000/svg';
const cr = (n) => `${Math.round(n).toLocaleString('en-GB')} CR`;
const num = (n) => Math.round(n).toLocaleString('en-GB');
const secs = (ms) => `${(ms / 1000).toFixed(1)}s`;
const signedPi = (n) => (n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : '±0');
const reduced = () => REDUCED.matches;
/** 2:15.4 - a time to the tenth, for the headline "real → predicted" line. */
const tenth = (ms) => {
  const t = Math.round(ms / 100);
  return `${Math.floor(t / 600)}:${String(((t % 600) / 10).toFixed(1)).padStart(4, '0')}`;
};
const metric = (k, v, note) => h('div', { class: 'metric' }, h('span', { text: k }), h('strong', { text: v }), note ? h('small', { text: note }) : null);
const gameTag = (game) => h('span', { class: `tag game-${game ?? 'classic'}`, text: game === 'respec' ? 'Re-spec' : game === 'stock' ? 'Stock' : 'Classic' });

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : String(kid));
  }
  return el;
}

function s(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) el.setAttribute(k, String(v));
  for (const kid of kids.flat()) if (kid) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return el;
}

function icon(id) {
  const el = s('svg', { class: 'ico', 'aria-hidden': 'true' });
  const u = document.createElementNS(SVG, 'use');
  u.setAttribute('href', `#i-${id}`);
  el.append(u);
  return el;
}

const classChip = (cls, pi) => h('span', { class: `class-chip c-${cls}` }, pi ? `${cls} ${pi}` : cls);
/** A build's class chip, marked GAME when its PI is the game's own (Garage's figure and the gap on hover). */
const piChip = (b) => (b.piSource === 'game'
  ? h('span', { class: 'pi-game', title: `Game ${b.pi} · Garage said ${b.predictedPi} (${signedPi(b.piGap)})` }, classChip(b.piClass, b.pi), h('span', { class: 'tag game-pi', text: 'Game' }))
  : classChip(b.piClass, b.pi));

function dtTag(car) {
  const src = car.drivetrainSource;
  const guessed = src === 'guess';
  const title = {
    recorded: 'Drivetrain recorded on your board',
    notes: 'Drivetrain read from your run notes',
    name: 'The official name says so',
    player: 'From your stock specs',
    guess: 'A guess from the name and car type. Fix it in Stock specs if it\'s wrong',
  }[src] ?? 'Drivetrain';
  return h('span', { class: `tag${guessed ? ' guess' : ''}`, title }, guessed ? `${car.drivetrain}?` : car.drivetrain);
}

async function api(path, { method = 'GET', body } = {}) {
  const headers = {};
  if (method !== 'GET') headers['x-garage'] = '1';
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { code: data.code, status: res.status });
  return data;
}

let toastTimer;
function toast(msg, bad = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.toggle('bad', bad);
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), bad ? 5000 : 2600);
}

function shake(el) {
  if (!el) return;
  el.classList.remove('shake', 'nope');
  void el.offsetWidth; // restart the animation
  el.classList.add(el.classList.contains('opt') ? 'nope' : 'shake');
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = h('textarea', { class: 'visually-hidden', 'aria-hidden': 'true' });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  }
}

function confetti() {
  if (reduced()) return;
  const layer = $('#fx');
  const colours = ['#ffe11a', '#3ec9ff', '#e5161f', '#ffffff', '#8a2be2', '#6ff0a0'];
  for (let i = 0; i < 70; i++) {
    const bit = h('i', { class: 'confetti' });
    bit.style.left = `${Math.random() * 100}vw`;
    bit.style.background = colours[i % colours.length];
    bit.style.setProperty('--dx', `${(Math.random() - 0.5) * 240}px`);
    bit.style.setProperty('--rot', `${360 + Math.random() * 720}deg`);
    bit.style.setProperty('--dur', `${1.2 + Math.random() * 1.2}s`);
    bit.style.animationDelay = `${Math.random() * 0.35}s`;
    layer.append(bit);
    setTimeout(() => bit.remove(), 3200);
  }
}

// Browser storage is a convenience only: it keeps an unfinished deal, the last mode and the
// From-stock filters across a reload. The mode is also remembered on the server.
const store = {
  get(key) { try { return JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { return null; } },
  set(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* private window or storage blocked: fine */ } },
};
function savePlay() {
  store.set(PLAY_KEY, { phase: state.phase, deal: state.deal, selected: state.selected, choices: state.choices, played: state.played, staleSeen: state.staleSeen.slice(-20) });
}
function loadPlay() {
  const p = store.get(PLAY_KEY);
  if (!p || !p.deal || !Array.isArray(p.deal.hand) || !p.deal.game) return; // a deal from before the modes is dropped
  if (p.deal.mode === 'daily' && p.deal.date !== state.status?.today) return; // yesterday's daily has gone
  state.deal = p.deal;
  state.phase = ['deal', 'build'].includes(p.phase) ? p.phase : 'lobby';
  state.selected = Number.isInteger(p.selected) && p.selected < p.deal.hand.length ? p.selected : -1;
  const car = p.deal.hand[state.selected];
  state.choices = car ? { ...startChoices(car), ...(p.choices ?? {}) } : {};
  state.played = p.played ?? null;
  state.staleSeen = Array.isArray(p.staleSeen) ? p.staleSeen.filter((x) => typeof x === 'string').slice(-20) : [];
  if (state.phase === 'build' && (state.selected < 0 || car?.needsSpecs)) state.phase = 'deal';
}
const saveOpts = () => store.set(OPTS_KEY, state.opts);

// ---------- data ----------

async function refreshStatus() {
  try {
    state.status = await api('/api/status');
    state.summary = state.status.summary;
    state.unlocked = state.status.unlocked;
  } catch (err) {
    state.status = null;
    toast(err.message, true);
  }
  updateChrome();
}

async function refreshDrafts() {
  const data = await api('/api/drafts');
  state.drafts = data.drafts;
  state.summary = data.summary;
  state.unlocked = data.unlocked;
  updateChrome();
}

const draftById = (id) => state.drafts.find((d) => d.id === id) ?? null;

function updateChrome() {
  const sum = state.summary;
  $('#nav-count').textContent = sum ? String(sum.drafts) : '';
  $('#nav-trophies').textContent = `${Object.keys(state.unlocked ?? {}).length}/${ACHIEVEMENTS.length}`;
  $('#nav-streak').textContent = sum?.streak ? `🔥${sum.streak}` : '';
  $('#nav-specs').textContent = state.status?.stock?.fh6?.available ? 'FH6' : state.status?.stock?.specs ? String(state.status.stock.specs) : '';
  const top = $('#top-summary');
  top.replaceChildren();
  if (sum && sum.drafts) {
    top.append('Streak ', h('b', { text: String(sum.streak) }));
  }
  const b = state.status?.board;
  $('#side-board').textContent = !state.status ? 'Server not answering.' : b.available ? `${b.runs} runs from Matsumi${b.source === 'file' ? ' (file)' : ''}. Read-only.` : 'No Matsumi board found.';
}

// ---------- routing ----------

function route() {
  const raw = location.hash.slice(1);
  const m = /^d\/([\w-]+)(?:\/(predict|tune|run))?$/.exec(raw);
  if (m) return { view: 'draft', id: m[1], tab: m[2] ?? 'predict' };
  return { view: VIEWS[raw] && raw !== 'draft' ? raw : 'play' };
}

function render() {
  const r = route();
  const navView = r.view === 'draft' ? 'play' : r.view;
  $$('.nav-item').forEach((a) => {
    const on = a.dataset.view === navView;
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  const title = r.view === 'draft' ? { predict: 'Prediction', tune: 'Starting tune', run: 'The run' }[r.tab] : VIEWS[r.view].title;
  document.title = `${title} · JS SPEC // GARAGE DRAFT`;
  $('#top-credits').hidden = true; // the build screen shows it again
  const root = $('#view');
  Promise.resolve(VIEWS[r.view].render(root, r)).catch((err) => {
    root.replaceChildren(h('div', { class: 'notice bad' }, icon('flag'), h('div', {}, err.message)));
  });
  updateChrome();
}

function go(hash) {
  if (location.hash === `#${hash}`) render();
  else location.hash = hash;
}

window.addEventListener('hashchange', () => { render(); $('#view').focus({ preventScroll: true }); window.scrollTo(0, 0); });

// ---------- stepper ----------

function stepper(current, draftId = null) {
  const steps = [['deal', 'Deal'], ['build', 'Build'], ['predict', 'Predict'], ['tune', 'Tune'], ['run', 'Run']];
  const idx = steps.findIndex(([id]) => id === current);
  return h('ol', { class: 'stepper', 'aria-label': 'Draft steps' }, steps.map(([id, label], i) => {
    const cls = `step${i < idx ? ' done' : ''}${i === idx ? ' current' : ''}`;
    const inner = [h('span', { text: label })];
    const linkable = draftId && i >= 2 && i !== idx;
    return h('li', {}, linkable
      ? h('button', { type: 'button', class: cls, onclick: () => go(`d/${draftId}/${id}`), 'aria-label': `${label} step` }, inner)
      : h('button', { type: 'button', class: cls, disabled: true, 'aria-current': i === idx ? 'step' : null, 'aria-label': `${label} step${i < idx ? ', done' : ''}` }, inner));
  }));
}

// ---------- play: lobby / deal / build ----------

async function renderPlay(root) {
  if (state.phase === 'deal' && state.deal) return renderDeal(root);
  if (state.phase === 'build' && state.deal && state.selected >= 0) return renderBuild(root);
  return renderLobby(root);
}

/** The query for a deal in the current mode (and, From stock, the current filters). */
function dealQuery(mode, seed = null) {
  const q = new URLSearchParams({ mode, game: state.game });
  if (seed !== null) q.set('seed', String(seed));
  if (state.game === 'stock') {
    if (state.opts.board) q.set('board', '1');
    for (const k of ['type', 'country', 'decade']) if (state.opts[k] !== '' && state.opts[k] != null) q.set(k, String(state.opts[k]));
  }
  return q;
}

/** Deal a round. Returns true when a deal is on the table. selectKey re-picks a car after a re-deal. */
async function startDeal(mode, { seed = null, selectKey = null } = {}) {
  if (state.busy) return false;
  const st = state.status;
  if (!st?.board.available) { toast('No Matsumi board to draft from. Start Matsumi or check Settings.', true); return false; }
  state.busy = true;
  try {
    const data = await api(`/api/deal?${dealQuery(mode, seed)}`);
    if (mode === 'daily' && data.played && data.givenUp) {
      toast(`You gave up today's ${GAME_LABEL[state.game]} daily. That still counts as your go: there's a new one tomorrow.`);
      return false;
    }
    if (mode === 'daily' && data.played) {
      go(`d/${data.played}/${draftById(data.played)?.result ? 'run' : 'predict'}`);
      toast(`You've already drafted today's ${GAME_LABEL[state.game]} daily. Here it is.`);
      return false;
    }
    state.deal = data.deal;
    state.played = data.played;
    state.selected = selectKey ? data.deal.hand.findIndex((c) => c.key === selectKey) : -1;
    state.choices = {};
    state.phase = 'deal';
    savePlay();
    go('play');
    return true;
  } catch (err) {
    toast(err.message, true);
    if (err.code === 'no-stock-cars' && state.phase === 'lobby') render();
    return false;
  } finally {
    state.busy = false;
  }
}

async function setGame(game) {
  if (state.game === game) return;
  state.game = game;
  store.set(GAME_KEY, game);
  render();
  try { await api('/api/settings', { method: 'PUT', body: { game } }); } catch { /* remembered in the browser anyway */ }
}

async function importFh6(btn, file = null) {
  if (state.busy) return;
  state.busy = true;
  if (btn) btn.disabled = true;
  toast(file ? `Reading ${file.name}…` : 'Fetching the FH6 car list from forza.net…');
  try {
    let body = {};
    if (file) {
      if (file.size > 8 * 1024 * 1024) throw new Error('That file is too big to be the car list (8 MB max).');
      body = { html: await file.text(), name: file.name };
    }
    const out = await api('/api/fh6/import', { method: 'POST', body });
    state.facets = null;
    await refreshStatus();
    toast(`Saved ${out.count} cars from the FH6 list${out.counts.skipped ? ` (${out.counts.skipped} rows skipped)` : ''}.`);
    render();
  } catch (err) {
    toast(err.message, true);
  } finally {
    state.busy = false;
    if (btn) btn.disabled = false;
  }
}

function modePicker() {
  const modes = [
    ['respec', 'Re-spec', 'R', 'Your real builds, new class targets. Strip or add parts from the build as it stands; the call starts from your real time.'],
    ['stock', 'From stock', 'S', 'Stock cars from the FH6 list or your own stock specs. Upgrade towards a class cap; the call comes from the PI curve.'],
  ];
  return h('fieldset', { class: 'mode-picker' },
    h('legend', { text: 'Game mode' }),
    h('div', { class: 'mode-opts' }, modes.map(([id, title, key, line]) => {
      const input = h('input', { type: 'radio', name: 'game', value: id, 'aria-describedby': `mode-${id}-line` });
      input.checked = state.game === id;
      input.addEventListener('change', () => setGame(id));
      return h('label', { class: `mode-opt ${id}` }, input,
        h('span', { class: 'mode-opt-face' },
          h('span', { class: 'mode-opt-top' }, h('i', { class: 'radio-dot', 'aria-hidden': 'true' }), h('strong', { text: title }), id === 'respec' ? h('span', { class: 'tag', text: 'Default' }) : null, h('kbd', { text: key })),
          h('span', { class: 'mode-opt-line', id: `mode-${id}-line`, text: line })));
    })));
}

function stockStatusLine(st) {
  const fh6 = st?.stock?.fh6;
  const mine = st?.stock?.specs ?? 0;
  return h('div', { class: 'stock-line' },
    icon('wrench'),
    h('span', {}, fh6?.available ? `FH6 list: ${num(fh6.count)} cars, fetched ${new Date(fh6.fetchedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}` : 'No FH6 list yet',
      ` · ${mine} stock spec${mine === 1 ? '' : 's'} of your own · `),
    h('a', { class: 'link-btn', href: '#stock', text: 'Stock specs' }),
    filtersOnLine());
}

/**
 * The From-stock filters you have on, with a way to clear them. Shown in the lobby too: the filter
 * panel lives on the deal screen, so without this a filter nothing fits would leave no way back.
 */
function filtersOnLine() {
  const o = state.opts;
  const on = [o.type, o.country, o.decade !== '' && o.decade != null ? `${o.decade}s` : '', o.board ? 'board cars to fill in' : ''].filter(Boolean);
  if (!on.length) return null;
  return h('span', { class: 'filters-on' }, ` · Filters on: ${on.join(', ')} · `,
    h('button', { type: 'button', class: 'link-btn', onclick: () => { state.opts = { ...NO_OPTS }; saveOpts(); render(); toast('Filters cleared.'); }, text: 'Clear filters' }));
}

function renderLobby(root) {
  const st = state.status;
  const sum = state.summary ?? { drafts: 0, finished: 0, streak: 0, bestBeat: null, bestStreak: 0 };
  const today = st?.today ?? '';
  const prettyDate = today ? new Date(`${today}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : '';
  const respec = state.game === 'respec';
  const dailyId = st?.dailyPlayed?.[state.game] ?? null;
  const dailyDraft = dailyId ? draftById(dailyId) : null;
  const dailyGivenUp = !!(dailyId && st?.dailyGivenUp?.[state.game]);
  const pending = state.drafts.filter((d) => !d.result);
  const done = state.drafts.filter((d) => d.result);
  const beatRate = done.length ? `${Math.round((done.filter((d) => d.result.beat).length / done.length) * 100)}%` : '—';
  const stockEmpty = !respec && st && !st.stock?.fh6?.available && !st.stock?.specs;
  const canDeal = !!st?.board.available && !(stockEmpty && !state.opts.board);

  const kids = [
    h('h1', {}, respec ? 'Re-spec it. ' : 'Draft it. Build it. ', 'Beat the prediction.'),
    h('p', { text: respec
      ? 'Take one of your real builds to a new class. Lock it in, get the call, then go and set it for real.'
      : 'Build a stock car up to a class cap. Lock it in, get the call, then go and set it for real.' }),
  ];

  if (!st) kids.push(h('div', { class: 'notice bad' }, icon('flag'), h('div', { text: 'The Garage server isn\'t answering. Is START-GARAGE.bat still open?' })));
  else if (!st.board.available) kids.push(h('div', { class: 'notice bad' }, icon('flag'), h('div', {}, h('strong', { text: 'No Matsumi board to draft from. ' }), st.board.reason, ' Start JS SPEC // MATSUMI from the JS Spec hub, then reload.')));
  else if (st.board.source === 'file') kids.push(h('div', { class: 'notice' }, icon('flag'), h('div', { text: `Matsumi isn't running, so your board was read straight from its runs file (read-only). Drafting works; logging runs to Matsumi needs it running.` })));

  kids.push(modePicker());

  if (stockEmpty) {
    const getBtn = h('button', { type: 'button', class: 'action-btn', onclick: () => importFh6(getBtn) }, icon('upload'), 'Get the FH6 car list');
    kids.push(h('section', { class: 'panel panel-pad stock-empty', 'aria-labelledby': 'stock-empty-title' },
      h('span', { class: 'panel-kicker', text: 'From stock needs stock specs' }),
      h('h2', { id: 'stock-empty-title', text: 'No stock cars to deal yet' }),
      h('p', { text: 'Every car on your board is already modified, so its board PI isn\'t its stock PI. From stock needs each car\'s real stock class and PI. Pick a way in:' }),
      h('div', { class: 'result-actions' },
        getBtn,
        h('a', { class: 'ghost-btn', href: '#stock' }, icon('wrench'), 'Enter stock specs'),
        h('button', { type: 'button', class: 'ghost-btn', onclick: () => { state.opts = { ...state.opts, board: true }; saveOpts(); startDeal('free'); } }, icon('cards'), 'Deal my board cars, I\'ll fill them in')),
      h('small', { class: 'muted', text: 'The FH6 list (about 670 cars, © Microsoft) is downloaded from forza.net onto this PC only, when you click. It\'s never part of the app\'s code.' })));
  } else if (!respec) {
    kids.push(stockStatusLine(st));
  }

  const dailyLine = respec
    ? 'One re-spec a day, seeded from the date. Same board, same day, same builds and targets: settle it with your mates.'
    : 'One From-stock deal a day, seeded from the date. Same board and car list, same cards.';
  kids.push(h('div', { class: 'lobby-grid' },
    h('button', { type: 'button', class: 'mode-card daily', onclick: () => startDeal('daily'), disabled: !canDeal },
      h('div', { class: 'mode-art' }, icon('calendar')),
      h('div', { class: 'mode-kicker' }, icon('calendar'), `Daily ${respec ? 'Re-spec' : 'From stock'}`),
      h('div', { class: 'mode-title', text: prettyDate || 'Today' }),
      h('div', { class: 'mode-sub', text: dailyLine }),
      h('div', { class: 'mode-foot' },
        dailyGivenUp ? h('span', { class: 'tag', text: 'Given up, back tomorrow' })
          : dailyDraft ? h('span', { class: 'tag good', text: dailyDraft.result ? `Done ${formatDelta(dailyDraft.result.deltaMs)}` : 'Locked in, not run yet' }) : h('span', { class: 'tag hot', text: 'Not played' }),
        h('kbd', { text: 'D' }),
        h('span', { class: 'mode-go' }, dailyGivenUp ? 'Played' : dailyDraft ? 'View' : 'Deal me in', icon('arrow')))),
    h('button', { type: 'button', class: 'mode-card free', onclick: () => startDeal('free'), disabled: !canDeal },
      h('div', { class: 'mode-art' }, icon('dice')),
      h('div', { class: 'mode-kicker' }, icon('dice'), `Free ${respec ? 'Re-spec' : 'From stock'}`),
      h('div', { class: 'mode-title', text: 'Random deal' }),
      h('div', { class: 'mode-sub', text: respec ? 'A fresh random seed every time. New builds, new targets, as often as you like.' : 'A fresh random seed every time. Filter by car type, country or decade on the deal screen.' }),
      h('div', { class: 'mode-foot' }, h('kbd', { text: 'F' }), h('span', { class: 'mode-go' }, 'Shuffle up', icon('arrow')))),
  ));

  const stats = h('div', { class: 'stat-strip' },
    h('div', { class: 'stat' }, h('span', { text: 'Drafts' }), h('strong', { text: String(sum.drafts) })),
    h('div', { class: 'stat' }, h('span', { text: 'Beat rate' }), h('strong', { text: beatRate })),
    h('div', { class: 'stat' }, h('span', { text: 'Streak' }), h('strong', { class: sum.streak ? 'accent' : '', text: sum.streak ? `🔥 ${sum.streak}` : '0' })),
    h('div', { class: 'stat' }, h('span', { text: 'Best beat' }), h('strong', { class: sum.bestBeat ? 'accent' : '', text: sum.bestBeat ?? '—' })));

  const below = [];
  if (!state.drafts.length) {
    below.push(h('section', { class: 'how-strip', 'aria-label': 'How it plays' }, (respec ? [
      ['1', 'Deal', 'Real builds off your board, each with a new class target and a budget.'],
      ['2', 'Re-spec', 'Strip parts to go down, add parts to go up. Land inside the target class.'],
      ['3', 'Predict', 'The call starts from your real time and moves with the PI change.'],
      ['4', 'Run it', 'Set it for real, log the time, beat the call, collect trophies.'],
    ] : [
      ['1', 'Deal', 'A class cap, a budget and 3-5 stock cars under it.'],
      ['2', 'Build', 'Buy parts. Stay under the cap and the budget. Chase the JS zone.'],
      ['3', 'Predict', 'The model calls your Matsumi time and where it lands on the board.'],
      ['4', 'Run it', 'Set it for real, log the time, beat the call, collect trophies.'],
    ]).map(([n, t, d]) => h('div', { class: 'how' }, h('b', { text: n }), h('strong', { text: t }), h('span', { text: d })))));
  }

  if (state.deal && state.phase === 'lobby') {
    kids.push(h('div', { class: 'notice' }, icon('cards'), h('div', {}, `You have an unfinished ${GAME_LABEL[state.deal.game]} deal. `, h('button', { type: 'button', class: 'link-btn', onclick: () => { state.game = state.deal.game; state.phase = state.selected >= 0 ? 'build' : 'deal'; go('play'); }, text: 'Pick it back up' }))));
  }

  if (pending.length) {
    below.push(h('section', { class: 'panel panel-pad' },
      h('div', { class: 'panel-title-row' }, h('div', {}, h('span', { class: 'panel-kicker', text: 'Waiting for a real run' }), h('h2', { text: 'Go set these for real' }))),
      h('div', { class: 'pending-list' }, pending.map((d) => h('div', { class: 'pending' },
        piChip(draftWithRealPi(d).build),
        h('div', { class: 'grow' }, h('strong', { text: d.car.car }), h('small', { text: `${GAME_LABEL[d.game] ?? 'Classic'} · ${d.mode === 'daily' ? `daily ${d.date}` : 'free draft'} · predicted ${formatTime(d.prediction.ms)} ±${secs(d.prediction.bandMs)}` })),
        h('button', { type: 'button', class: 'ghost-btn', onclick: () => go(`d/${d.id}/tune`) }, icon('wrench'), 'Tune'),
        h('button', { type: 'button', class: 'action-btn', onclick: () => go(`d/${d.id}/run`) }, icon('flag'), 'Log time'))))));
  }
  root.replaceChildren(
    h('div', { class: 'showroom' }, turntable(stats), h('div', { class: 'start' }, kids)),
    ...(below.length ? [h('div', { class: 'below' }, below)] : []));
}

/** Your showroom car on its turntable, with the picker and your record under it. */
function turntable(stats) {
  const saved = store.get(CAR_KEY);
  const name = h('h2');
  const paint = h('p');
  const car = h('div', { role: 'img' });
  const show = (c) => {
    name.textContent = c.name;
    paint.textContent = c.paint;
    car.className = `show-car ${c.id}`;
    car.setAttribute('aria-label', `${c.name} in ${c.paint}, turning on a stand`);
  };
  const first = SHOWROOM.find((c) => c.id === saved) ?? SHOWROOM[0];
  show(first);
  return h('section', { class: 'stage', 'aria-label': 'Your showroom car' },
    h('div', { class: 'stage-name' }, name, paint),
    h('div', { class: 'stand', 'aria-hidden': 'true' }),
    car,
    h('fieldset', { class: 'car-picker' },
      h('legend', { class: 'visually-hidden', text: 'Showroom car' }),
      SHOWROOM.map((c) => {
        const input = h('input', { type: 'radio', name: 'showroom', value: c.id });
        input.checked = c === first;
        input.addEventListener('change', () => { store.set(CAR_KEY, c.id); show(c); });
        return h('label', {}, input, h('span', { class: 'pick-face' }, h('i', { class: c.id, 'aria-hidden': 'true' }), h('span', {}, h('b', { text: c.short }), c.paint)));
      })),
    stats);
}

/** The build screen's stand (#239): the dealt car's maker in 3D, as your own badge picture when there is one. */
function brandStand(carName) {
  const maker = makerOf(carName);
  const lines = standLines(maker?.name ?? carName);
  // The text has to fit the stand, so longer names come out smaller. A capital is about 0.62 em wide.
  const size = Math.round(Math.min(lines.length > 1 ? 80 : 108, 372 / (0.62 * Math.max(...lines.map((l) => l.length)))));
  const solid = h('div', { class: 'brand-solid' }, slices(() => h('span', { class: 'brand-word' }, lines.map((l) => h('b', { text: l })))));
  solid.style.fontSize = `${size}px`;
  if (maker) loadBadge(maker.id).then((src) => {
    if (!src) return;
    solid.classList.add('badge');
    solid.replaceChildren(...slices(() => h('img', { src, alt: '' })));
  });
  // The car's full name is right beside it as real text, so this copy is only decoration.
  return h('div', { class: 'brand-stage', 'aria-hidden': 'true' }, h('div', { class: 'stand' }), h('div', { class: 'brand-turn' }, solid));
}

/** One flat shape, stacked front to back to make it solid. The last one is the front face. */
function slices(make, n = 20) {
  return Array.from({ length: n }, (_, i) => {
    const el = make();
    el.classList.add('slice');
    if (i === n - 1) el.classList.add('front');
    el.style.transform = `translate(-50%, -50%) translateZ(${(i - n / 2) * 1.3}px)`;
    return el;
  });
}

/** Your badge picture for this maker as a data: URL, or null. Fetched once, however many slices use it. */
async function loadBadge(id) {
  try {
    const res = await fetch(`/badges/${id}.png`);
    if (res.status !== 200) return null;
    const blob = await res.blob();
    const src = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
    const test = new Image();
    test.src = src;
    await test.decode(); // a damaged picture throws here, and the name stays
    return src;
  } catch { return null; }
}

// ---------- the deal ----------

function respecCardEl(c, i) {
  const down = c.target.dir === 'down';
  const need = down ? c.currentPi - c.target.pi : c.target.min - c.currentPi;
  return h('button', {
    type: 'button', class: `car-card respec ${c.target.dir}`, 'aria-pressed': String(state.selected === i), 'data-i': i,
    'aria-label': `${i + 1}: ${c.brief}. Real time ${formatTime(c.realMs)}. Budget ${num(c.budget)} credits.`,
    onclick: () => selectCard(i),
    ondblclick: () => { selectCard(i); draftSelected(); },
  },
  h('span', { class: 'card-pick', text: 'Picked' }),
  h('div', { class: 'card-top' }, h('span', { class: 'card-key', text: String(i + 1) }), classChip(c.currentClass, c.currentPi), h('span', { class: 'card-arrow', 'aria-hidden': 'true', text: '→' }), classChip(c.target.cls, c.target.pi), h('span', { class: `tag ${down ? 'cool' : 'hot'}`, text: down ? 'Strip' : 'Add' })),
  h('div', { class: 'card-name', text: c.car }),
  c.status ? h('div', { class: 'card-status', title: 'Status label from your board', text: `“${c.status}”` }) : null,
  h('div', { class: 'card-layout', text: layoutLine(c) }),
  h('div', { class: 'card-stats' },
    h('div', {}, h('span', { text: 'Real' }), h('b', { text: formatTime(c.realMs) })),
    h('div', {}, h('span', { text: down ? 'Strip' : 'Add' }), h('b', { text: `${need}+ PI` })),
    h('div', {}, h('span', { text: 'Budget' }), h('b', { text: num(c.budget) }))),
  h('div', { class: 'card-board' }, dtTag(c), h('span', { text: down ? `Down to ${c.target.label}` : `Up to ${c.target.label}` }), c.runCount > 1 ? h('span', { class: 'muted', text: `· ${c.runCount} runs` }) : null));
}

function stockCardEl(c, i, d) {
  const pw = c.hp ? Math.round(c.hp / (c.kg / 1000)) : null;
  const over = !c.needsSpecs && c.basePi >= d.cap.pi;
  const facts = [c.type, c.country, c.year].filter(Boolean).join(' · ');
  const source = c.needsSpecs ? null : h('span', { class: 'tag', title: c.source === 'fh6' ? 'Stock PI from the official FH6 car list' : 'From your stock specs', text: c.source === 'fh6' ? 'FH6 list' : 'Your specs' });
  return h('button', {
    type: 'button', class: `car-card stock${c.needsSpecs ? ' needs' : ''}${over ? ' over' : ''}`, 'aria-pressed': String(state.selected === i), 'data-i': i,
    'aria-label': c.needsSpecs ? `${i + 1}: ${c.car}, stock specs needed` : `${i + 1}: ${c.car}, stock ${c.baseClass} ${c.basePi}, ${c.drivetrain}`,
    onclick: () => selectCard(i),
    ondblclick: () => { selectCard(i); draftSelected(); },
  },
  h('span', { class: 'card-pick', text: 'Picked' }),
  h('div', { class: 'card-top' }, h('span', { class: 'card-key', text: String(i + 1) }),
    c.needsSpecs ? h('span', { class: 'tag bad', text: 'Needs stock specs' }) : classChip(c.baseClass, c.basePi), dtTag(c), source),
  h('div', { class: 'card-name', text: c.car }),
  h('div', { class: 'card-layout', text: facts || layoutLine(c) }),
  h('div', { class: 'card-stats' },
    h('div', {}, h('span', { text: 'Power' }), h('b', { title: c.powerGiven ? 'From your stock specs' : 'Estimated for its PI', text: c.hp ? `${c.powerGiven ? '' : '~'}${num(c.hp)}` : '?' })),
    h('div', {}, h('span', { text: 'Weight (kg)' }), h('b', { title: c.weightGiven ? 'From your stock specs' : 'Estimated', text: c.kg ? `${c.weightGiven ? '' : '~'}${num(c.kg)}` : '?' })),
    h('div', {}, h('span', { text: 'Hp per tonne' }), h('b', { text: pw ? String(pw) : '?' }))),
  over ? h('div', { class: 'card-warn', text: `Already ${c.basePi} stock: at or over the cap` }) : null,
  h('div', { class: 'card-board' }, c.board
    ? ['Your board:', h('b', { text: formatTime(c.board.timeMs) }), classChip(c.board.class, c.board.pi), h('span', { class: 'muted', text: '(modified)' })]
    : h('span', { class: 'muted', text: 'No Matsumi time yet' })));
}

async function loadFacets() {
  if (state.facets) return state.facets;
  try { state.facets = (await api('/api/fh6')).facets; } catch { state.facets = { types: [], countries: [], decades: [] }; }
  return state.facets;
}

function filtersPanel(d) {
  const facets = state.facets ?? { types: [], countries: [], decades: [] };
  const active = ['type', 'country', 'decade'].filter((k) => state.opts[k] !== '' && state.opts[k] != null).length + (state.opts.board ? 1 : 0);
  const select = (key, label, items, fmt = (v) => String(v)) => {
    const el = h('select', { id: `flt-${key}`, disabled: !items.length && key !== 'decade' ? true : null },
      h('option', { value: '', text: items.length ? `Any ${label.toLowerCase()}` : 'Get the FH6 list first' }),
      items.map((it) => h('option', { value: String(it.value), text: `${fmt(it.value)} (${it.n})` })));
    el.value = String(state.opts[key] ?? '');
    return h('label', { class: 'field' }, h('span', { text: label }), el);
  };
  const board = h('input', { type: 'checkbox', id: 'flt-board' });
  board.checked = !!state.opts.board;
  const redealWith = async (opts) => {
    const prev = state.opts;
    state.opts = opts;
    saveOpts();
    // Nothing fits these filters: keep the deal on screen and the filters it was dealt with.
    if (!(await startDeal(d.mode, { seed: d.mode === 'free' ? d.seed : null })) && state.deal === d) {
      state.opts = prev;
      saveOpts();
      if (state.phase === 'deal' && route().view === 'play') renderDeal($('#view'));
    }
  };
  const apply = () => redealWith({ board: board.checked, type: $('#flt-type').value, country: $('#flt-country').value, decade: $('#flt-decade').value });
  return h('details', { class: 'panel filters', open: active ? true : null },
    h('summary', {}, h('strong', { text: 'Filters' }), active ? h('span', { class: 'tag hot', text: `${active} ON` }) : h('small', { text: 'car type, country, decade, board cars' })),
    h('div', { class: 'filter-row' },
      select('type', 'Car type', facets.types),
      select('country', 'Country', facets.countries),
      select('decade', 'Decade', facets.decades.length ? facets.decades : [], (v) => `${v}s`),
      h('label', { class: 'check' }, board, h('span', { text: 'Also deal my board cars (I\'ll fill in their stock specs)' }))),
    h('div', { class: 'filter-actions' },
      h('button', { type: 'button', class: 'ghost-btn', onclick: apply }, icon('dice'), d.mode === 'daily' ? 'Re-deal today\'s with these' : 'Re-deal with these'),
      active ? h('button', { type: 'button', class: 'link-btn', onclick: () => redealWith({ ...NO_OPTS }), text: 'Clear filters' }) : null));
}

function dealStripChips(d) {
  if (d.game !== 'respec') {
    return [
      h('div', { class: 'deal-chip cap' }, h('span', { text: 'PI cap' }), h('strong', {}, d.cap.label)),
      h('div', { class: 'deal-chip' }, h('span', { text: 'Budget' }), h('strong', {}, num(d.budget), h('em', { text: 'CR' }))),
      h('div', { class: 'deal-chip' }, h('span', { text: 'Hand' }), h('strong', {}, String(d.hand.length), h('em', { text: 'cars' }))),
    ];
  }
  const sel = d.hand[state.selected];
  return [
    h('div', { class: 'deal-chip cap' }, h('span', { text: 'The job' }), h('strong', {}, sel ? `${sel.target.dir === 'down' ? '↓' : '↑'} ${sel.target.label}` : h('em', { class: 'pick-first', text: 'pick a build' }))),
    h('div', { class: 'deal-chip' }, h('span', { text: 'Budget' }), h('strong', {}, sel ? num(sel.budget) : '—', h('em', { text: sel ? 'CR' : 'per build' }))),
    h('div', { class: 'deal-chip' }, h('span', { text: 'Hand' }), h('strong', {}, String(d.hand.length), h('em', { text: 'builds' }))),
  ];
}

function renderDeal(root) {
  const d = state.deal;
  const respec = d.game === 'respec';
  if (!respec && !state.facets) loadFacets().then(() => { if (state.phase === 'deal' && route().view === 'play') renderDeal(root); });
  const cards = d.hand.map((c, i) => (respec ? respecCardEl(c, i) : stockCardEl(c, i, d)));
  cards.forEach((c, i) => c.style.setProperty('--i', i));
  const sel = d.hand[state.selected];
  root.replaceChildren(...[
    stepper('deal'),
    h('div', { class: 'page-head' },
      h('div', {},
        h('div', { class: 'eyebrow', text: `${respec ? 'Re-spec' : 'From stock'}, ${d.mode === 'daily' ? `daily ${d.date}` : `free, seed ${d.seed}`}` }),
        h('h1', {}, respec ? 'Pick a build' : 'Pick a car'),
        h('p', { text: respec
          ? 'Real builds off your Matsumi board, as they stand. Each one has a new class target: strip parts to take it down, add parts to push it up. The call starts from your real time.'
          : 'Stock cars that fit under the cap, with room to build. Stock PI comes from the FH6 list or your own stock specs. A drivetrain with ? is a guess: fix it with "Stock specs".' })),
      h('div', { class: 'head-actions' },
        h('button', { type: 'button', class: 'ghost-btn', onclick: () => { state.phase = 'lobby'; savePlay(); go('play'); } }, icon('back'), 'Lobby'),
        d.mode === 'free' ? h('button', { type: 'button', class: 'ghost-btn', onclick: () => startDeal('free') }, icon('dice'), 'Re-deal') : null)),
    h('div', { class: 'deal-strip', id: 'deal-strip' }, dealStripChips(d)),
    respec ? null : filtersPanel(d),
    h('div', { class: 'hand', role: 'group', 'aria-label': 'Your hand' }, cards),
    h('div', { class: 'deal-actions' },
      h('button', { type: 'button', class: 'action-btn big', id: 'draft-it', disabled: !sel, onclick: draftSelected }, icon('wrench'), draftLabel(sel)),
      respec ? null : h('button', { type: 'button', class: 'ghost-btn', id: 'edit-specs', disabled: !sel, onclick: () => editSelectedSpecs() }, icon('gear'), 'Stock specs'),
      h('span', { class: 'hint' }, h('kbd', { text: '1' }), '–', h('kbd', { text: String(d.hand.length) }), ' pick · ', h('kbd', { text: 'Enter' }), ' draft · ', h('kbd', { text: 'Esc' }), ' lobby')),
  ].filter(Boolean));
}

const draftLabel = (car) => (!car ? 'Pick one first' : car.needsSpecs ? `Fill in the ${car.car}` : car.target ? `Re-spec the ${car.car}` : `Draft the ${car.car}`);

function layoutLine(c) {
  const where = c.drivetrain === 'FWD' ? 'Front-drive' : c.frontPct <= 39 ? 'Rear-engined' : c.frontPct <= 44 ? 'Mid-engined' : c.frontPct >= 56 ? 'Heavy nose' : 'Front-engined';
  return `${where} · ${c.frontPct}% front${c.year ? ` · ${c.year}` : ''}`;
}

function selectCard(i) {
  state.selected = i;
  savePlay();
  $$('.car-card').forEach((c) => c.setAttribute('aria-pressed', String(Number(c.dataset.i) === i)));
  const btn = $('#draft-it');
  const car = state.deal.hand[i];
  if (btn && car) {
    btn.disabled = false;
    btn.replaceChildren(icon('wrench'), draftLabel(car));
  }
  const edit = $('#edit-specs');
  if (edit) edit.disabled = !car;
  if (state.deal.game === 'respec') $('#deal-strip')?.replaceChildren(...dealStripChips(state.deal));
  $(`.car-card[data-i="${i}"]`)?.focus({ preventScroll: true });
}

/** Re-deal the same deal (same seed or date) after stock specs change, keeping the picked car. */
async function redeal(key, thenDraft = false) {
  const d = state.deal;
  const ok = await startDeal(d.mode, { seed: d.mode === 'free' ? d.seed : null, selectKey: key });
  if (ok && thenDraft) draftSelected();
}

function editSelectedSpecs() {
  const car = state.deal?.hand[state.selected];
  if (!car) return;
  openSpecDialog({
    car: car.car,
    stockPi: car.basePi ?? '',
    drivetrain: car.drivetrain,
    drivetrainSource: car.drivetrainSource,
    hp: car.powerGiven ? car.hp : '',
    kg: car.weightGiven ? car.kg : '',
    fromList: car.source === 'fh6',
    onSaved: () => redeal(car.key),
  });
}

function draftSelected() {
  if (state.selected < 0) return;
  const d = state.deal;
  const car = d.hand[state.selected];
  if (car.needsSpecs) {
    openSpecDialog({ car: car.car, drivetrain: car.drivetrain, drivetrainSource: car.drivetrainSource, onSaved: () => redeal(car.key, true) });
    return;
  }
  if (!car.target && car.basePi >= d.cap.pi) {
    toast(`The ${car.car} is already ${car.basePi} PI stock, at or over the ${d.cap.label} cap. Pick another car.`, true);
    return;
  }
  state.phase = 'build';
  state.choices = startChoices(car);
  savePlay();
  go('play');
  window.scrollTo(0, 0); // the deal's button is low on a phone; start the build at the car
}

// ---------- build ----------

let buildCtx = null;
let openCat = null; // the part whose choices are showing

function openPart(id) {
  openCat = id;
  for (const el of $$('.cat')) {
    const on = el.dataset.cat === id;
    el.classList.toggle('open', on);
    $('.cat-head', el).setAttribute('aria-expanded', String(on));
  }
}

function renderBuild(root) {
  const d = state.deal;
  const car = d.hand[state.selected];
  const limits = limitsFor(d, car);
  const cats = resolveOptions(car);
  const respec = !!car.fitted;
  const t = car.target;

  const catEls = cats.map((cat) => {
    const fit = respec ? cat.options.find((x) => x.id === car.fitted[cat.id]) : null;
    const head = h('button', { type: 'button', class: 'cat-head', id: `head-${cat.id}`, 'aria-controls': `opts-${cat.id}` },
      h('b', { text: cat.label }), h('span', { class: 'cat-pick' }), h('span', { class: 'cat-pips', 'aria-hidden': 'true' }, cat.options.map(() => h('i'))), h('em', { class: 'cat-pi' }));
    // Opens on focus too, so Tab goes from a part to its choices without an extra key press.
    head.addEventListener('focus', () => openPart(cat.id));
    head.addEventListener('click', () => openPart(cat.id));
    return h('div', { class: 'cat', 'data-cat': cat.id }, head, h('fieldset', { class: 'cat-opts', id: `opts-${cat.id}` },
      h('legend', {}, h('span', { class: 'visually-hidden', text: `${cat.label}. ` }), fit ? `On the car: ${fit.label}. ${cat.blurb}` : cat.blurb),
      h('div', { class: 'opts' }, cat.options.map((o) => {
        const input = h('input', { type: 'radio', name: `cat-${cat.id}`, value: o.id, 'data-cat': cat.id });
        input.checked = state.choices[cat.id] === o.id;
        input.addEventListener('change', () => choose(cat.id, o.id, input));
        let meta;
        let src = null; // where this option's PI and price come from: verified (real data) or estimated
        if (fit && o.id === fit.id) meta = h('span', { class: 'opt-meta' }, h('span', { class: 'fitted-tag', text: 'On the car' }), h('span', { text: 'Free · ±0 PI' }));
        else if (fit) {
          const dpi = o.pi - fit.pi;
          const cost = partCost(fit, o);
          meta = h('span', { class: 'opt-meta' },
            h('span', { class: dpi > 0 ? 'pi-plus' : dpi < 0 ? 'pi-minus' : '', text: `${signedPi(dpi)} PI` }),
            h('span', { text: cost.action === 'strip' ? `Labour ${cr(cost.credits)}` : cost.credits ? cr(cost.credits) : 'Free' }));
          src = provenanceOf(o, fit, cost.action);
        } else if (o.id === 'stock') meta = h('span', { class: 'opt-meta', text: 'Free · ±0 PI' });
        else {
          meta = h('span', { class: 'opt-meta' }, h('span', { class: o.pi > 0 ? 'pi-plus' : o.pi < 0 ? 'pi-minus' : '', text: `${signedPi(o.pi)} PI` }), h('span', { text: o.credits ? cr(o.credits) : 'Free' }));
          src = provenanceOf(o);
        }
        return h('label', { class: `opt${fit && o.id === fit.id ? ' fitted' : ''}`, 'data-cat': cat.id, 'data-opt': o.id },
          input,
          h('span', { class: 'opt-face' },
            h('span', { class: 'opt-name', text: o.label }),
            meta,
            src ? h('span', { class: 'opt-src', 'data-pi': src.pi.kind, 'data-price': src.price.kind, title: src.title || null, text: src.line }) : null,
            o.swapUnverified ? h('span', { class: 'opt-swap', text: `≈ ${o.swapNote}` }) : null,
            o.note ? h('span', { class: 'opt-note', text: o.note }) : null,
            h('span', { class: 'opt-warn', hidden: true })));
      }))));
  });

  const kicker = respec ? `Re-spec, ${d.mode === 'daily' ? `daily ${d.date}` : 'free'}` : `From stock, ${d.mode === 'daily' ? `daily ${d.date}` : 'free'}`;
  const stage = h('section', { class: 'build-stage', 'aria-label': 'The build' },
    h('div', { class: 'build-top' }, h('div', { class: 'build-name' },
      h('p', { class: 'build-kicker', text: kicker }),
      h('h1', { text: car.car }),
      h('p', { class: 'job' }, respec
        ? [t.dir === 'down' ? 'Strip it to ' : 'Push it to ', h('b', { text: `${t.cls}, ${t.min} to ${t.pi} PI` })]
        : ['Build it up to ', h('b', { text: d.cap.label })]),
      h('div', { class: 'rail-tags' }, respec ? [classChip(car.currentClass, car.currentPi), h('span', { class: 'card-arrow', 'aria-hidden': 'true', text: '→' })] : null, h('span', { id: 'rail-class' }), dtTag(car), h('span', { class: 'tag', id: 'rail-dt' })),
      respec ? h('div', { class: 'rail-real' }, 'Real time ', h('b', { text: formatTime(car.realMs) }), ` at ${car.currentClass} ${car.currentPi}`, car.status ? h('span', { class: 'muted', text: `, “${car.status}”` }) : null) : null,
      !respec && !car.board ? h('div', { class: 'rail-real muted', text: 'No Matsumi time for this car yet.' }) : null), brandStand(car.car)),
    h('div', { class: 'meter big', id: 'meter-pi' },
      h('div', { class: 'meter-head' }, h('span', { text: respec ? 'PI against the target' : 'PI against the cap' }), h('strong', { id: 'pi-text' })),
      h('div', { class: `bar${respec ? ' windowed' : ''}`, role: 'meter', id: 'pi-bar', 'aria-label': respec ? `Performance index; target ${t.min} to ${t.pi}` : 'Performance index', 'aria-valuemin': String(respec ? Math.min(t.min, car.currentPi) : car.basePi), 'aria-valuemax': String(respec ? Math.max(t.pi, car.currentPi) : d.cap.pi) },
        respec ? h('div', { class: 'bar-zone', id: 'pi-zone' }) : null,
        h('div', { class: 'bar-fill', id: 'pi-fill' }),
        respec ? h('div', { class: 'bar-tick', id: 'pi-tick', title: `The build now: ${car.currentPi}` }) : null),
      respec ? h('div', { class: 'bar-legend' }, h('span', {}, h('i', { class: 'zone' }), `${t.label} window ${t.min}–${t.pi}`), h('span', {}, h('i', { class: 'tick' }), `was ${car.currentPi}`)) : null,
      h('div', { class: 'meter-foot' }, h('span', { id: 'pi-left' }), h('span', { id: 'pi-sweet' })),
      h('div', { class: 'pi-source', id: 'pi-source' })),
    h('div', { class: 'meter big', id: 'meter-budget' },
      h('div', { class: 'meter-head' }, h('span', { text: 'Spent' }), h('strong', { id: 'budget-text' })),
      h('div', { class: 'bar', role: 'meter', id: 'budget-bar', 'aria-label': 'Credits spent', 'aria-valuemin': '0', 'aria-valuemax': String(limits.budget) }, h('div', { class: 'bar-fill', id: 'budget-fill' })),
      h('div', { class: 'meter-foot' }, h('span', { id: 'budget-left' }), h('span', { id: 'budget-pct' }))));

  const parts = h('section', { class: 'parts-menu', 'aria-label': 'Parts' },
    h('div', { class: 'cats' }, catEls),
    h('div', { class: 'rail-actions' },
      h('button', { type: 'button', class: 'lock-btn', id: 'lock-in', onclick: lockIn, 'aria-describedby': 'lock-why' }, 'Lock it in', h('kbd', { text: 'L' })),
      h('div', { class: 'lock-why', id: 'lock-why', role: 'status' }),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'ghost-btn', onclick: () => { state.phase = 'deal'; savePlay(); go('play'); } }, icon('back'), 'Back to the deal'),
        h('button', { type: 'button', class: 'ghost-btn', onclick: () => { state.choices = startChoices(car); savePlay(); renderBuild(root); toast(respec ? 'Back to the build as it was.' : 'Back to stock.'); } }, icon('reset'), 'Start again'))));

  const more = h('section', { class: 'build-more', 'aria-label': 'How it will drive' },
    h('div', { class: 'meter' },
      h('div', { class: 'meter-head' }, h('span', { text: 'Balance' }), h('strong', { id: 'rot-text' })),
      h('div', { class: 'balance', id: 'balance', role: 'img' }, h('div', { class: 'balance-track' }), h('div', { class: 'balance-zone', id: 'balance-zone' }), h('div', { class: 'balance-mark', id: 'balance-mark' })),
      h('div', { class: 'balance-ends' }, h('span', { text: 'Pushes' }), h('span', { text: 'JS zone' }), h('span', { text: 'Loose' })),
      h('div', { class: 'bite-row' }, h('span', {}, 'Front bite ', h('b', { id: 'bite-num' })), h('span', { class: 'pips', id: 'bite-pips' }, [1, 2, 3, 4, 5].map(() => h('i'))))),
    h('div', { class: 'spec-grid', id: 'spec-grid' }),
    h('div', { class: 'js-badge', id: 'js-badge' }, h('span', { class: 'js-mark', text: 'JS' }), h('div', {}, h('strong', { id: 'js-title' }), h('span', { id: 'js-text' }))),
    h('div', { class: 'meter real-pi', id: 'real-pi' }),
    h('p', { class: 'build-help' }, respec
      ? 'Parts are priced from what\'s on the car now. Taking PI off costs labour: a quarter of the dearer part, at least 500 CR, and nothing is refunded. Putting PI on costs the new part\'s price. '
      : 'Stay inside the budget and the cap. PI under the cap is pace left on the table, but grip beats power on a climb. Hit the JS zone for the driver bonus. ',
    h('kbd', { text: 'Tab' }), ' between parts, ', h('kbd', { text: '←' }), h('kbd', { text: '→' }), ' to choose, ', h('kbd', { text: 'L' }), ' to lock in.'),
    h('div', { class: 'rail-data', id: 'rail-data', text: carDataLine(car.car) }));

  root.replaceChildren(stepper('build'), h('div', { class: 'build-grid' }, stage, parts, more));

  $('#top-credits').hidden = false;
  buildCtx = { car, limits, cats, lastClass: null, respec };
  openPart(cats.some((c) => c.id === openCat) ? openCat : cats[0].id);
  refreshBuild();
  loadRealPi();
}

// ---------- the game's own PI for the build on screen (js-spec-idm#90) ----------
// The reading lives on the server (PC only to change it). It counts only while the build on screen
// is exactly the build it was read from; any change makes it stale, and stale sticks.

/** The reading's standing for this build: 'none' | 'other' | 'stale' | 'current'. */
function benchState(car, choices) {
  const rec = state.bench;
  const st = realPiState(rec, car, choices);
  return st === 'current' && state.staleSeen.includes(rec.at) ? 'stale' : st;
}

/** The build on screen isn't the one the reading came from (a part, the car, its drivetrain): it's out of date now. */
function noteBuildChange() {
  const rec = state.bench;
  if (!rec || !buildCtx || state.staleSeen.includes(rec.at)) return;
  if (realPiState(rec, buildCtx.car, state.choices) === 'current') return;
  state.staleSeen = [...state.staleSeen, rec.at].slice(-20);
  savePlay();
  if (!rec.staleAt && !readOnly()) {
    api('/api/real-pi/stale', { method: 'POST', body: { at: rec.at } }).then((r) => { if (r.bench?.at === state.bench?.at) state.bench = r.bench; }).catch(() => {});
  }
}

/** Fetch the reading and any Data Out offer for this car near its predicted class, then redraw. */
async function loadRealPi() {
  if (!buildCtx) return;
  const ctx = buildCtx;
  const cls = computeBuild(ctx.car, state.choices, ctx.limits).piClass;
  try {
    const r = await api(`/api/real-pi?${new URLSearchParams({ car: ctx.car.car, cls })}`);
    if (buildCtx !== ctx) return; // the page moved on meanwhile
    state.bench = r.bench;
    state.offer = r.offer;
    refreshBuild();
  } catch { /* the reading is optional: the build works without it */ }
}

/** Save the game's PI for the build on screen (typed in, or the Data Out offer). */
async function saveBenchPi(pi, source) {
  const d = state.deal;
  const car = d.hand[state.selected];
  const opts = d.game === 'stock' ? { board: !!d.opts?.includeBoard, type: d.opts?.type ?? '', country: d.opts?.country ?? '', decade: d.opts?.decade ?? '' } : undefined;
  try {
    const r = await api('/api/real-pi', { method: 'PUT', body: { mode: d.mode, game: d.game, seed: d.seed, date: d.date, car: car.car, choices: state.choices, opts, pi, source } });
    state.bench = r.bench;
    refreshBuild();
    toast(`Saved: ${gapLine(r.bench)}.`);
  } catch (err) {
    toast(err.message, true);
  }
}

async function clearBenchPi() {
  try {
    await api('/api/real-pi', { method: 'DELETE' });
    state.bench = null;
    refreshBuild();
    toast('Real PI cleared. Garage\'s prediction is back in charge.');
  } catch (err) {
    toast(err.message, true);
  }
}

/** The small "real PI (from the game)" form: a number, Save, and Clear when there's one to clear. */
function realPiForm({ onSave, onClear }) {
  const input = h('input', { type: 'number', inputmode: 'numeric', min: String(REAL_PI_MIN), max: String(REAL_PI_MAX), step: '1', placeholder: 'e.g. 803', 'aria-label': 'Real PI from the game', class: 'real-pi-input' });
  const form = h('form', { class: 'real-pi-form', onsubmit: (e) => { e.preventDefault(); onSave(input.value.trim()); } },
    input,
    h('button', { type: 'submit', class: 'ghost-btn' }, 'Save'),
    onClear ? h('button', { type: 'button', class: 'link-btn', onclick: onClear }, 'Clear') : null);
  return form;
}

/** "Data Out saw it at S2 803 2 min ago" + the one-click button. Never filled in on its own. */
function offerLine(offer, onUse) {
  const mins = Math.max(0, Math.round(offer.agoMs / 60_000));
  return h('div', { class: 'real-pi-offer' },
    h('button', { type: 'button', class: 'ghost-btn', onclick: onUse }, `Use the game's PI (${offer.pi})`),
    h('small', { class: 'muted', text: `Data Out saw this car at ${offer.cls} ${offer.pi} ${mins ? `${mins} min ago` : 'just now'}.` }));
}

/** The panel on the build screen. `pred` is Garage's build, `st` the reading's standing. */
function drawBenchPanel(pred, st) {
  const el = $('#real-pi');
  if (!el) return;
  const rec = state.bench;
  const ro = readOnly();
  const mine = st === 'current' || st === 'stale' ? rec : null;
  const offer = state.offer && !(st === 'current' && state.offer.pi === rec.pi) ? state.offer : null;
  fill(el,
    h('div', { class: 'meter-head' }, h('span', { text: 'Real PI (from the game)' }), st === 'current' ? h('span', { class: 'tag game-pi', text: 'In use' }) : null),
    st === 'current'
      ? h('div', { class: 'real-pi-now' }, h('strong', { text: gapLine(rec) }), h('small', { class: 'muted', text: `The PI meter, class and cap use the game's number. ${rec.source === 'telemetry' ? 'From Data Out' : 'Typed in'}, ${when(rec.at)}. Changing any part makes it out of date.` }))
      : st === 'stale'
        ? h('div', { class: 'real-pi-now stale' }, h('strong', { text: `Game ${rec.pi} · from before your last change` }), h('small', { text: `Not used: Garage's prediction (${pred.piClass} ${pred.pi}) is back in charge. Read the PI off the game again and enter it.` }))
        : h('small', { class: 'muted', text: ro ? 'If the game shows a different PI for this build, set it from the PC.' : 'Optional. If the game shows a different PI for this build, enter it here.' }),
    offer && !ro ? offerLine(offer, () => saveBenchPi(offer.pi, 'telemetry')) : null,
    ro ? (mine ? h('small', { class: 'muted', text: 'Set on the PC: the phone can see it but not change it.' }) : null)
      : realPiForm({ onSave: (v) => saveBenchPi(v, 'manual'), onClear: mine ? clearBenchPi : null }));
}

function choose(catId, optId, input) {
  const { car, limits } = buildCtx;
  const check = checkChoiceReal(car, state.choices, catId, optId, limits, state.bench, benchState(car, state.choices));
  if (!check.ok) {
    // Refused: snap back to what was picked, and make it obvious why.
    const prev = $(`input[name="cat-${catId}"][value="${state.choices[catId]}"]`);
    if (prev) prev.checked = true;
    shake(input.closest('.opt'));
    shake($(check.limit === 'budget' ? '#meter-budget' : '#meter-pi'));
    toast(check.reason, true);
    prev?.focus({ preventScroll: true });
    return;
  }
  state.choices = { ...state.choices, [catId]: optId };
  savePlay();
  refreshBuild();
  loadRealPi(); // the Data Out offer depends on the class
}

function refreshBuild() {
  const { car, limits, cats, respec } = buildCtx;
  noteBuildChange();
  const pred = computeBuild(car, state.choices, limits);
  const st = benchState(car, state.choices);
  // With a current reading, PI, class, cap and over/under are the game's; otherwise Garage's.
  const b = applyRealPi(pred, state.bench, st);
  const game = b.piSource === 'game';
  const budget = limits.budget;

  // The parts list: what's picked, how far up its range that is, and the PI it moves
  for (const cat of cats) {
    const el = $(`.cat[data-cat="${cat.id}"]`);
    const pick = cat.options.find((o) => o.id === state.choices[cat.id]);
    if (!el || !pick) continue;
    const from = respec ? cat.options.find((o) => o.id === car.fitted[cat.id])?.pi ?? 0 : 0;
    const at = cat.options.indexOf(pick);
    const level = cat.options.filter((o, i) => o.pi < pick.pi || (o.pi === pick.pi && i <= at)).length;
    const change = pick.pi - from;
    $('.cat-pick', el).textContent = pick.label;
    $('.cat-pi', el).textContent = change ? `${signedPi(change)} PI` : respec && pick.id === car.fitted[cat.id] ? 'As it is' : '0 PI';
    $$('.cat-pips i', el).forEach((pip, i) => pip.classList.toggle('on', i < level));
  }
  $('#top-credits').replaceChildren('Credits left ', h('b', { text: num(b.creditsLeft) }));

  // Budget meter
  const spentPct = Math.min(100, (b.credits / budget) * 100);
  $('#budget-text').replaceChildren(num(b.credits), h('em', { text: ` / ${num(budget)}` }));
  const bf = $('#budget-fill');
  bf.style.width = `${spentPct}%`;
  bf.classList.toggle('hot', spentPct >= 90);
  $('#budget-bar').setAttribute('aria-valuenow', String(b.credits));
  $('#budget-left').replaceChildren(h('b', { text: num(b.creditsLeft) }), ' CR left');
  $('#budget-pct').textContent = `${Math.round(spentPct)}% spent`;

  const pf = $('#pi-fill');
  const sw = $('#pi-sweet');
  $('#pi-bar').setAttribute('aria-valuenow', String(b.pi));
  if (respec) {
    // PI meter for a re-spec: the target window, where the build started, and where it is now.
    const t = car.target;
    const lo = Math.min(t.min, car.currentPi, b.pi) - 15;
    const hi = Math.max(t.pi, car.currentPi, b.pi) + 15;
    const at = (p) => Math.max(0, Math.min(100, ((p - lo) / (hi - lo)) * 100));
    pf.style.width = `${at(b.pi)}%`;
    const zone = $('#pi-zone');
    zone.style.left = `${at(t.min)}%`;
    zone.style.width = `${at(t.pi) - at(t.min)}%`;
    $('#pi-tick').style.left = `${at(car.currentPi)}%`;
    const inWindow = !b.overPi && !b.underPi;
    pf.classList.toggle('hot', inWindow);
    pf.classList.toggle('over', !inWindow);
    $('#pi-text').replaceChildren(game ? h('small', { class: 'game-word', text: 'Game ' }) : '', String(b.pi), h('em', { text: ` / ${t.min}–${t.pi}` }));
    $('#pi-left').replaceChildren(...(b.overPi ? [h('b', { text: String(b.overPi) }), ' PI still to strip']
      : b.underPi ? [h('b', { text: String(b.underPi) }), ' PI still to add']
        : [h('b', { text: String(b.piLeft) }), ` PI of room · ${signedPi(b.piChange)} from the build`]));
    sw.className = inWindow ? 'sweet' : '';
    sw.textContent = inWindow ? (b.piLeft === 0 ? 'On target' : 'In the window') : '';
  } else {
    // PI meter from stock: scale from just under the stock PI to the cap.
    const lo = car.basePi - 20;
    const piPct = Math.max(0, Math.min(100, ((b.pi - lo) / (limits.capPi - lo)) * 100));
    $('#pi-text').replaceChildren(game ? h('small', { class: 'game-word', text: 'Game ' }) : '', String(b.pi), h('em', { text: ` / ${limits.capPi}` }));
    pf.style.width = `${piPct}%`;
    const sweet = !b.overPi && b.piLeft <= 5;
    pf.classList.toggle('hot', sweet);
    pf.classList.toggle('over', !!b.overPi); // only the game's number can be over: Garage refuses parts that would be
    $('#pi-left').replaceChildren(...(b.overPi ? [h('b', { text: String(b.overPi) }), ' PI over the cap'] : [h('b', { text: String(b.piLeft) }), ' PI left under the cap']));
    sw.className = sweet ? 'sweet' : '';
    sw.textContent = sweet ? (b.piLeft === 0 ? 'On the cap' : 'Sweet spot') : '';
  }
  // Where the PI comes from: the game (with Garage's figure and the gap) or Garage's prediction.
  $('#pi-source').replaceChildren(game
    ? h('span', {}, h('b', { text: gapLine(state.bench) }), h('span', { class: 'muted', text: ' · PI checks use the game\'s number' }))
    : h('span', { class: 'muted', text: 'Predicted by Garage' }));

  // Class chip, with a pop when the class changes
  const chip = $('#rail-class');
  chip.replaceChildren(piChip(b));
  if (buildCtx.lastClass && buildCtx.lastClass !== b.piClass && !reduced()) chip.firstChild.classList.add('class-pop');
  buildCtx.lastClass = b.piClass;
  $('#rail-dt').textContent = b.drivetrain === car.drivetrain ? aspirationLabel(b.aspiration) : `→ ${b.drivetrain}`;

  // Balance: rotation −4 … +7, JS zone 1-3
  const pos = (r) => ((Math.max(-4, Math.min(7, r)) + 4) / 11) * 100;
  const zone = $('#balance-zone');
  zone.style.left = `${pos(JS_SPEC.minRot - 0.5)}%`;
  zone.style.width = `${pos(JS_SPEC.maxRot + 0.5) - pos(JS_SPEC.minRot - 0.5)}%`;
  $('#balance-mark').style.left = `${pos(b.rotation)}%`;
  const rotWord = b.rotation >= 5 ? 'Rear problems (bad)' : b.rotation >= 4 ? 'Lively' : b.rotation >= 1 ? 'Rotates' : b.rotation >= -1 ? 'Neutral' : 'Pushes';
  $('#rot-text').textContent = `${b.rotation > 0 ? '+' : ''}${b.rotation} · ${rotWord}`;
  $('#balance').setAttribute('aria-label', `Rotation ${b.rotation}. JS zone is ${JS_SPEC.minRot} to ${JS_SPEC.maxRot}.`);
  $('#bite-num').textContent = String(b.bite);
  $$('#bite-pips i').forEach((p, i) => p.classList.toggle('on', i < b.bite));

  // JS Spec badge
  const badge = $('#js-badge');
  const was = badge.classList.contains('on');
  badge.classList.toggle('on', b.js);
  if (b.js && !was && buildCtx.seen) toast('JS Spec! Front grip. Rear problems.');
  buildCtx.seen = true;
  $('#js-title').textContent = b.js ? 'JS Spec ✓' : 'Not JS Spec yet';
  const needs = [];
  if (b.drivetrain === 'FWD') needs.push('rear-drive (no FWD)');
  if (b.bite < JS_SPEC.minBite) needs.push(`front bite ${JS_SPEC.minBite}+ (has ${b.bite})`);
  if (b.rotation < JS_SPEC.minRot) needs.push(`a looser rear (rotation ${b.rotation}, wants ${JS_SPEC.minRot}–${JS_SPEC.maxRot})`);
  if (b.rotation > JS_SPEC.maxRot) needs.push(`a calmer rear (rotation ${b.rotation}, wants ${JS_SPEC.minRot}–${JS_SPEC.maxRot})`);
  $('#js-text').textContent = b.js ? ' Front grip. Rear problems. Driver bonus unlocked.' : ` Needs ${needs.join(', ')}.`;

  // Specs
  $('#spec-grid').replaceChildren(
    ...[['Power', `${num(b.hp)} hp`], ['Weight', `${num(b.kg)} kg`], ['Hp per tonne', String(b.pw)],
      ['Tyres', b.compound === 'semi' ? 'Semi' : b.compound[0].toUpperCase() + b.compound.slice(1)], ['Aero', { none: 'None', front: 'Splitter', rear: 'Wing', full: 'Full' }[b.aero]], ['Widths', `${b.widths.front}/${b.widths.rear}`]]
      .map(([k, v]) => h('div', {}, h('span', { text: k }), h('b', { text: v, title: v }))));

  // Can it be locked in yet?
  const problem = lockProblem(b, car.target ?? null);
  $('#lock-why').textContent = problem ? `Not yet: ${game ? `the game says ${b.pi}. ` : ''}${problem}` : '';
  $('#lock-in').classList.toggle('not-yet', !!problem);

  drawBenchPanel(pred, st);

  // Warn on options that would bust a limit from here. With the game's number in use, the PI after a
  // change is an estimate (the game's PI + Garage's change for that part), and says so.
  for (const cat of cats) {
    for (const o of cat.options) {
      const label = $(`.opt[data-cat="${cat.id}"][data-opt="${o.id}"]`);
      if (!label) continue;
      const warn = $('.opt-warn', label);
      const chk = state.choices[cat.id] === o.id ? { ok: true } : checkChoiceReal(car, state.choices, cat.id, o.id, limits, state.bench, st);
      label.classList.toggle('busts', !chk.ok);
      warn.hidden = chk.ok;
      warn.textContent = chk.ok ? '' : chk.limit === 'budget' ? `${num(chk.build.overBudget)} CR over` : chk.estimate ? `About ${chk.estimate.over} PI over (estimate)` : `${chk.build.overPi} PI over`;
    }
  }
}

async function lockIn() {
  if (state.busy || !buildCtx) return;
  const d = state.deal;
  const car = d.hand[state.selected];
  const st = benchState(car, state.choices);
  const problem = lockProblem(applyRealPi(computeBuild(car, state.choices, buildCtx.limits), state.bench, st), car.target ?? null);
  if (problem) {
    shake($('#meter-pi'));
    toast(`Not yet: ${st === 'current' ? `the game says ${state.bench.pi}. ` : ''}${problem}`, true);
    return;
  }
  state.busy = true;
  const btn = $('#lock-in');
  if (btn) btn.disabled = true;
  try {
    const opts = d.game === 'stock' ? { board: !!d.opts?.includeBoard, type: d.opts?.type ?? '', country: d.opts?.country ?? '', decade: d.opts?.decade ?? '' } : undefined;
    // realPiAt: the game's reading goes with the draft only when this page showed it as current.
    const realPiAt = st === 'current' ? state.bench.at : undefined;
    const { draft } = await api('/api/drafts', { method: 'POST', body: { mode: d.mode, game: d.game, seed: d.seed, date: d.date, car: car.car, choices: state.choices, opts, realPiAt } });
    if (draft.realPi) state.bench = null;
    state.justLocked = draft.id;
    state.phase = 'lobby';
    state.deal = null;
    state.selected = -1;
    savePlay();
    await refreshDrafts();
    await refreshStatus();
    go(`d/${draft.id}/predict`);
  } catch (err) {
    toast(err.message, true);
    if (btn) btn.disabled = false;
  } finally {
    state.busy = false;
  }
}

// ---------- a saved draft: predict / tune / run ----------

async function renderDraft(root, r) {
  let d = draftById(r.id);
  if (!d) {
    await refreshDrafts();
    d = draftById(r.id);
  }
  if (!d) {
    root.replaceChildren(h('div', { class: 'empty' }, h('strong', { text: 'That draft no longer exists.' }), h('a', { class: 'link-btn', href: '#play', text: 'Back to the garage' })));
    return;
  }
  // With the game's own PI, the draft shows it everywhere (marked GAME, with Garage's figure and the gap).
  const raw = d;
  d = draftWithRealPi(raw);
  const game = d.build.piSource === 'game';
  const head = h('div', { class: 'page-head' },
    h('div', {},
      h('div', { class: 'eyebrow', text: `${d.game === 'respec' ? 'Re-spec' : d.game === 'stock' ? 'From stock' : 'Classic'}, ${d.mode === 'daily' ? `daily ${d.date}` : 'free draft'}, ${d.game === 'respec' ? `${d.car.currentClass} ${d.car.currentPi} → ${d.cap.label}` : `${d.cap.label} cap`}, ${num(d.budget)} CR` }),
      h('h1', {}, d.car.car, ' ', h('span', { text: `${d.build.piClass} ${d.build.pi}` }), game ? h('span', { class: 'tag game-pi', text: 'Game' }) : null),
      game ? h('p', { class: 'muted', text: `${gapLine(raw.realPi)}${d.build.overPi ? `. By the game's number it's ${d.build.overPi} PI over the ${d.cap.label} ${d.game === 'respec' ? 'target' : 'cap'}` : d.build.underPi ? `. By the game's number it's ${d.build.underPi} PI short of ${d.cap.cls}` : ''}.` }) : null),
    h('div', { class: 'head-actions' }, h('a', { class: 'ghost-btn', href: '#play' }, icon('cards'), 'Garage')));
  const body = h('div');
  root.replaceChildren(stepper(r.tab, d.id), head, body);
  if (r.tab === 'tune') return renderTune(body, d);
  if (r.tab === 'run') return renderRun(body, d, raw);
  return renderPredict(body, d, raw);
}

/** The game's PI on a locked-in draft: shown to anyone, set or cleared only on the PC. */
function draftRealPiPanel(d, raw) {
  const el = h('section', { class: 'panel panel-pad real-pi' });
  const ro = readOnly();
  const rec = raw.realPi ?? null;
  const reload = async () => { await refreshDrafts(); render(); };
  const save = async (pi, source) => {
    try {
      const r = await api(`/api/drafts/${d.id}/real-pi`, { method: 'PUT', body: { pi, source } });
      toast(`Saved: ${gapLine(r.draft.realPi)}.`);
      await reload();
    } catch (err) { toast(err.message, true); }
  };
  const clear = async () => {
    try {
      await api(`/api/drafts/${d.id}/real-pi`, { method: 'DELETE' });
      toast('Real PI cleared.');
      await reload();
    } catch (err) { toast(err.message, true); }
  };
  // The result is scored with the PI known at lock-in; a number set since is shown for information.
  const lock = lockInPi(raw);
  const fromLockIn = rec && lock.source === 'game' && lock.at === rec.at && lock.pi === rec.pi;
  const uses = fromLockIn
    ? 'The class, cap check, board slot and Matsumi log use it'
    : `Shown for information: the board slot, trophies and Matsumi log use the PI at lock-in (${lock.source === 'game' ? 'the game\'s' : 'Garage\'s'} ${lock.cls} ${lock.pi})`;
  const draw = (offer) => fill(el,
    h('span', { class: 'panel-kicker', text: 'Real PI (from the game)' }),
    rec ? h('div', { class: 'real-pi-now' }, h('strong', { text: gapLine(rec) }), h('small', { class: 'muted', text: `${rec.source === 'telemetry' ? 'From Data Out' : 'Typed in'}, ${when(rec.at)}. ${uses}; the time was predicted at Garage's ${rec.predictedPi}.` }))
      : h('p', { class: 'muted', text: `Garage predicted ${d.build.piClass} ${d.build.pi} for this build. ${ro ? 'If the game showed something else, set it from the PC.' : 'If the game shows something else, enter it.'}` }),
    offer && !ro && !(rec && rec.pi === offer.pi) ? offerLine(offer, () => save(offer.pi, 'telemetry')) : null,
    ro ? (rec ? h('small', { class: 'muted', text: 'Set on the PC: the phone can see it but not change it.' }) : null)
      : realPiForm({ onSave: (v) => save(v, 'manual'), onClear: rec ? clear : null }));
  draw(null);
  api(`/api/real-pi?${new URLSearchParams({ car: d.car.car, cls: raw.build.piClass })}`).then((r) => { if (r.offer) draw(r.offer); }).catch(() => {});
  return el;
}

function renderPredict(root, d, raw = d) {
  const p = d.prediction;
  const pl = d.placement;
  const b = d.build;
  const animate = state.justLocked === d.id && !reduced();
  state.justLocked = null;

  const timeEl = h('div', { class: 'big-time', 'aria-live': 'polite', text: animate ? '3:30.000' : formatTime(p.ms) });
  if (!animate) timeEl.classList.add('settled');
  // Band visual: ± band on a little track spanning a couple of bands either side.
  const span = p.bandMs * 2.5;
  const at = (ms) => `${((ms - (p.ms - span)) / (2 * span)) * 100}%`;
  const bandViz = h('div', { class: 'band-viz', 'aria-hidden': 'true' },
    h('div', { class: 'bv-track' }), h('div', { class: 'bv-band' }), h('div', { class: 'bv-dot' }),
    h('div', { class: 'bv-label', text: formatTime(p.loMs) }), h('div', { class: 'bv-label', text: formatTime(p.hiMs) }));
  const [, bandEl, dot, l1, l2] = bandViz.children;
  bandEl.style.left = at(p.loMs);
  bandEl.style.width = `${(p.bandMs * 2 / (2 * span)) * 100}%`;
  dot.style.left = at(p.ms);
  l1.style.left = at(p.loMs);
  l2.style.left = at(p.hiMs);

  const chips = [
    ['Overall', `#${pl.overall}`, ` of ${pl.overallOf}`],
    [`In ${pl.cls}`, `#${pl.classPos}`, ` of ${pl.classOf}`],
    [pl.classPos === 1 ? 'Class lead by' : 'To class best', pl.gapToClassMs === null ? '—' : `${pl.gapToClassMs < 0 ? '−' : '+'}${(Math.abs(pl.gapToClassMs) / 1000).toFixed(2)}`, 's'],
  ].map(([k, v, small], i) => {
    const c = h('div', { class: 'place-chip' }, h('span', { text: k }), h('strong', {}, v, h('small', { text: small })));
    c.style.setProperty('--i', i);
    return c;
  });

  const rs = d.game === 'respec' && p.anchored;
  const anchorLine = rs
    ? h('div', { class: 'anchor-line' }, 'Your real time: ', h('b', { text: formatTime(p.realMs) }), ' → predicted ', h('b', { class: 'accent', text: tenth(p.ms) }), ` at ${b.predictedClass ?? b.piClass} ${b.predictedPi ?? b.pi}${b.piSource === 'game' ? ', Garage\'s PI' : ''}`)
    : d.game === 'stock'
      ? h('div', { class: 'anchor-line muted' }, d.car.board
        ? `Your board has this car at ${d.car.board.class} ${d.car.board.pi} (${formatTime(d.car.board.timeMs)}): a modified build, so the call comes from the PI curve.`
        : 'No Matsumi time for this car yet: this is the PI curve\'s call.')
      : null;
  const hero = h('section', { class: `reveal-hero${animate ? '' : ' instant'}` },
    h('div', { class: 'reveal-kicker', text: rs ? 'Predicted Matsumi Climb' : 'Predicted Matsumi Climb' }),
    h('div', { class: 'reveal-car', text: rs ? `${d.car.car} · ${d.car.currentClass} ${d.car.currentPi} → ${b.piClass} ${b.pi} · ${b.drivetrain}${b.js ? ' · JS Spec' : ''}` : `${d.car.car} · ${b.piClass} ${b.pi} · ${b.drivetrain}${b.js ? ' · JS Spec' : ''}` }),
    timeEl,
    anchorLine,
    h('div', { class: 'band-line' }, `± ${secs(p.bandMs)} `, h('small', { text: rs ? `(anchored on your real run; a fresh car would be ±${secs(p.stockBandMs)})` : '(80% band from your real runs)' })),
    bandViz,
    h('div', { class: 'place-chips' }, chips),
    h('div', { class: 'reveal-actions' },
      h('button', { type: 'button', class: 'ghost-btn', onclick: () => go(`d/${d.id}/tune`) }, icon('wrench'), 'Starting tune'),
      h('button', { type: 'button', class: 'action-btn big', onclick: () => go(`d/${d.id}/run`) }, icon('flag'), d.result ? 'See the result' : 'Go set it for real'),
      h('button', { type: 'button', class: 'ghost-btn', onclick: () => copyShare(d) }, icon('copy'), 'Copy')));

  // Board slice
  const slice = h('table', { class: 'board-slice' }, h('tbody', {}, pl.neighbours.map((n) => h('tr', { class: n.you ? 'you' : '' },
    h('td', { text: `#${n.rank}` }),
    h('td', {}, n.you ? `You: ${d.car.car}` : n.car),
    h('td', {}, classChip(n.class, n.you ? b.pi : n.pi)),
    h('td', { class: 't', text: formatTime(n.ms) })))));

  // Breakdown
  const baseS = p.baseMs / 1000;
  const items = rs
    ? [
      h('li', {}, h('span', { text: `Your real run at ${d.car.currentClass} ${d.car.currentPi}` }), h('span', { class: 'pct', text: '' }), h('span', { class: 'sec', text: formatTime(p.realMs) })),
      h('li', {},
        h('span', { text: `PI change ${signedPi(p.piChange)} × ${Math.abs(p.slope).toFixed(3)} s/PI` }),
        h('span', { class: 'pct', text: '' }),
        h('span', { class: `sec ${p.curveMs < 0 ? 'faster' : 'slower'}`, text: `${p.curveMs > 0 ? '+' : p.curveMs < 0 ? '−' : '±'}${(Math.abs(p.curveMs) / 1000).toFixed(2)}s` }),
        h('small', { text: 'The fitted curve\'s slope across the change (smoothed over 40 PI), applied to your real time.' })),
    ]
    : [h('li', {}, h('span', {}, `Base: PI curve at ${b.predictedPi ?? b.pi}`), h('span', { class: 'pct', text: '' }), h('span', { class: 'sec', text: formatTime(p.baseMs) }))];
  for (const a of p.adjustments) {
    const sec = baseS * a.pct / 100;
    items.push(h('li', {},
      h('span', { text: a.label }),
      h('span', { class: `pct ${a.pct < 0 ? 'faster' : 'slower'}`, text: `${a.pct > 0 ? '+' : '−'}${Math.abs(a.pct).toFixed(2)}%` }),
      h('span', { class: `sec ${a.pct < 0 ? 'faster' : 'slower'}`, text: `${sec > 0 ? '+' : '−'}${Math.abs(sec).toFixed(2)}s` }),
      h('small', { text: a.why })));
  }
  if (!p.adjustments.length) items.push(h('li', {}, h('span', { class: 'muted', text: rs ? 'No change in adjustments: the parts you changed don\'t move the nudges.' : 'No adjustments: a textbook build for its PI.' }), h('span'), h('span')));
  items.push(h('li', { class: 'total' }, h('span', { text: 'Predicted' }), h('span', { class: 'pct', text: `${p.adjPct > 0 ? '+' : p.adjPct < 0 ? '−' : ''}${Math.abs(p.adjPct).toFixed(2)}%` }), h('span', { class: 'sec', text: formatTime(p.ms) })));

  const buildPanel = h('section', { class: 'panel panel-pad' },
    h('div', { class: 'panel-title-row' }, h('div', {}, h('span', { class: 'panel-kicker', text: 'The build' }), h('h2', { text: `${num(b.credits)} of ${num(d.budget)} CR` }))),
    h('ul', { class: 'parts' }, b.parts.length ? b.parts.map((x) => h('li', {}, h('span', { text: partLine(x) }), h('span', { text: `${signedPi(x.pi)} PI · ${x.action === 'strip' ? 'labour ' : ''}${cr(x.credits)}` }))) : h('li', {}, h('span', { text: rs ? 'No changes.' : 'Bone stock. Brave.' }), h('span'))),
    h('p', { class: 'build-line', text: `${num(b.hp)} hp · ${num(b.kg)} kg · ${b.pw} hp/t · rotation ${b.rotation > 0 ? '+' : ''}${b.rotation} · bite ${b.bite}${b.js ? ' · JS Spec' : ''}` }));
  root.replaceChildren(h('div', { class: 'reveal-grid' },
    h('div', { class: 'stack' }, hero, buildPanel, draftRealPiPanel(d, raw)),
    h('div', { class: `stack${animate ? ' reveal-late' : ''}` },
      h('section', { class: 'panel panel-pad' },
        h('div', { class: 'panel-title-row' }, h('div', {}, h('span', { class: 'panel-kicker', text: 'On your real board' }), h('h2', { text: `Would slot in at #${pl.overall}` }))),
        slice),
      h('section', { class: 'panel panel-pad' },
        h('div', { class: 'panel-title-row' }, h('div', {}, h('span', { class: 'panel-kicker', text: 'How the model got there' }), h('h2', { text: 'Breakdown' })), h('a', { class: 'link-btn', href: '#model', text: 'About the model' })),
        h('ul', { class: 'breakdown' }, items)))));

  if (animate) rollTime(timeEl, p.ms);
}

/** "Strip Engine: Race → Stock" for a re-spec change, "Engine: Race" for a part bought from stock. */
function partLine(x) {
  if (!x.action || !x.from) return `${x.categoryLabel}: ${x.label}`;
  return `${{ strip: 'Strip', add: 'Add', swap: 'Swap' }[x.action]} ${x.categoryLabel.toLowerCase()}: ${x.from} → ${x.label}`;
}

function rollTime(el, target) {
  const start = target + 60_000;
  const t0 = performance.now();
  const dur = 1500;
  const step = (now) => {
    const k = Math.min(1, (now - t0) / dur);
    const eased = 1 - (1 - k) ** 4;
    el.textContent = formatTime(start - (start - target) * eased);
    if (k < 1) requestAnimationFrame(step);
    else {
      el.textContent = formatTime(target);
      el.classList.add('settled');
    }
  };
  requestAnimationFrame(step);
}

async function copyShare(d) {
  const ok = await copyText(shareCard(d, { streak: d.result?.streak ?? 0 }));
  toast(ok ? 'Result copied. Send it to a mate.' : 'Couldn\'t reach the clipboard. Select the text and copy it.', !ok);
}

function tuneInputsLine(d, input) {
  const b = d.build;
  const i = input ?? { weight: b.kg, frontPct: b.frontPct, powerHp: b.hp, drivetrain: b.drivetrain, piClass: b.piClass, compound: b.compound, aero: b.aero, tyreWidthF: b.widths.front, tyreWidthR: b.widths.rear };
  return `${num(i.weight)} kg · ${i.frontPct}% front · ${num(i.powerHp)} hp · ${i.drivetrain} · ${i.piClass} · ${i.compound} tyres ${i.tyreWidthF}/${i.tyreWidthR} · aero ${i.aero}`;
}

async function renderTune(root, d) {
  root.replaceChildren(h('div', { class: 'loading' }, h('span', { class: 'spinner' }), 'Asking Tune for a starting setup…'));
  let data;
  try {
    data = await api(`/api/drafts/${d.id}/tune`);
  } catch (err) {
    data = { available: false, reason: err.message, tuneUrl: state.status?.tune.url };
  }
  // Tune opens with this car filled in (?car=, the same input Tune's maths got). Over Tailscale the
  // link follows this page's host (lib/links.mjs).
  const input = data.input ?? data.sheet?.input ?? null;
  const tuneUrl = localAppHref(tuneHref(data.tuneUrl ?? state.status?.tune.url ?? 'http://127.0.0.1:4181', input), location.hostname);
  const openTune = h('a', { class: 'ghost-btn', href: tuneUrl, target: '_blank', rel: 'noopener noreferrer' }, icon('out'), 'Open in Tune');
  const inputsText = tuneInputsLine(d, input);
  const kids = [
    h('div', { class: 'page-head' },
      h('div', {},
        h('div', { class: 'eyebrow', text: 'Starting tune, from JS SPEC // TUNE' }),
        h('h2', { text: 'Starting setup, JS Spec style' }),
        h('p', { text: 'Worked out by Tune\'s own maths for this exact build. "Open in Tune" opens Tune with this car already filled in, ready to save or tweak. If your copy of Tune is older and opens empty, type in the car numbers below.' })),
      h('div', { class: 'head-actions' }, openTune,
        h('button', { type: 'button', class: 'action-btn', onclick: () => go(`d/${d.id}/run`) }, icon('flag'), d.result ? 'See the result' : 'Go set it for real'))),
    h('div', { class: 'tune-head' },
      h('div', { class: 'tune-inputs' }, h('strong', { text: 'Car numbers for Tune: ' }), inputsText),
      h('button', { type: 'button', class: 'ghost-btn', onclick: async () => toast((await copyText(sheetText(d, data.sheet, inputsText))) ? 'Setup copied.' : 'Couldn\'t copy.') }, icon('copy'), 'Copy setup')),
  ];
  if (!data.available) {
    kids.push(h('div', { class: 'notice' }, icon('wrench'), h('div', {}, h('strong', { text: data.reason || 'Tune not found; open JS SPEC // TUNE' }), ' ', h('a', { class: 'link-btn', href: tuneUrl, target: '_blank', rel: 'noopener noreferrer', text: 'Open JS SPEC // TUNE' }), ' to fill this car in there, or type the numbers above in by hand.')));
  } else {
    kids.push(h('div', { class: 'tune-grid' }, data.sheet.sections.map((sec) => h('section', { class: 'panel tune-card' },
      h('h3', { text: sec.title }),
      sec.rows.map((row) => h('div', { class: 'trow' },
        h('span', { text: row.label }), h('b', { text: row.value }),
        h('small', {}, row.range ? h('i', { text: `try ${row.range}. ` }) : null, row.why)))))));
    if (data.sheet.notes?.length) kids.push(h('ul', { class: 'tune-notes' }, data.sheet.notes.map((n) => h('li', { text: n }))));
  }
  root.replaceChildren(...kids);
}

function sheetText(d, sheet, inputsText) {
  const lines = [`JS SPEC // GARAGE DRAFT - starting tune`, `${d.car.car} · ${d.build.piClass} ${d.build.pi}`, inputsText, ''];
  if (sheet) for (const sec of sheet.sections) {
    lines.push(sec.title.toUpperCase());
    for (const r of sec.rows) lines.push(`  ${r.label.padEnd(22)} ${r.value}${r.range ? `   (try ${r.range})` : ''}`);
  }
  else lines.push('Tune not found; open JS SPEC // TUNE');
  return lines.join('\n');
}

function renderRun(root, d, raw = d) {
  if (!d.result) return renderRunForm(root, d);
  const r = d.result;
  const animate = state.justResult === d.id;
  state.justResult = null;
  const fresh = new Set(animate ? r.fresh ?? [] : []);
  const hero = h('section', { class: `result-hero ${r.beat ? 'win' : 'lose'}` },
    h('div', { class: 'stamp', text: r.beat ? 'Beat it' : r.grade === 'BULLSEYE' ? 'Called it' : 'Missed it' }),
    h('div', { class: 'delta', text: formatDelta(r.deltaMs) }),
    h('div', { class: 'result-sub' }, 'Real ', h('b', { text: formatTime(r.realMs) }), ' vs predicted ', h('b', { text: formatTime(d.prediction.ms) }), ` ±${secs(d.prediction.bandMs)}`),
    h('div', { class: 'score-row' },
      h('div', {}, h('span', { text: 'Grade' }), h('strong', { class: r.grade.length > 8 ? 'small' : '', text: r.grade })),
      h('div', {}, h('span', { text: 'Accuracy' }), h('strong', { text: `${r.accuracy}%` })),
      h('div', {}, h('span', { text: 'Points' }), h('strong', { text: num(r.points) })),
      h('div', {}, h('span', { text: 'Streak' }), h('strong', { text: r.streak ? `🔥 ${r.streak}` : '0' }))));

  const achs = (r.achievements ?? []).map((id) => ACHIEVEMENTS.find((a) => a.id === id)).filter(Boolean);
  const achEls = achs.map((a, i) => {
    const el = h('div', { class: 'ach' }, fresh.has(a.id) ? h('span', { class: 'ach-new', text: 'New' }) : null, h('span', { class: 'ach-icon', text: a.icon }), h('div', {}, h('strong', { text: a.title }), h('small', { text: a.how })));
    el.style.setProperty('--i', i);
    if (!animate) el.style.animation = 'none';
    return el;
  });

  const settings = state.status?.settings ?? {};
  let matsumi;
  if (d.matsumi) matsumi = h('div', { class: 'matsumi-box' }, h('strong', { text: 'On your Matsumi board ✓' }), `Logged ${new Date(d.matsumi.at).toLocaleString('en-GB')}.`);
  else if (!settings.matsumiLogging) matsumi = h('div', { class: 'matsumi-box' }, h('strong', { text: 'Matsumi logging is off' }), 'Garage never writes to your board on its own. Turn on "Matsumi logging" in ', h('a', { class: 'link-btn', href: '#settings', text: 'Settings' }), ' to get an opt-in button for each run.');
  else {
    matsumi = h('div', { class: 'matsumi-box' },
      h('strong', { text: 'Optional: put this run on your Matsumi board' }),
      // What's sent: the PI known at lock-in, as the result was scored (js-spec-idm#94).
      `Sends ${d.car.car}, ${lockInPi(raw).cls} ${lockInPi(raw).pi}, ${formatTime(r.realMs)}, ${d.build.drivetrain}, status "JS Garage draft". Nothing is sent until you click.`,
      h('div', {}, h('button', { type: 'button', class: 'ghost-btn', id: 'log-matsumi', onclick: () => logToMatsumi(d) }, icon('upload'), 'Also log this run to Matsumi')));
  }

  root.replaceChildren(h('div', { class: 'run-grid' },
    h('div', { class: 'stack' },
      hero,
      h('div', { class: 'result-actions' },
        h('button', { type: 'button', class: 'action-btn', onclick: () => copyShare(d) }, icon('copy'), 'Copy result'),
        h('button', { type: 'button', class: 'ghost-btn', onclick: () => { state.phase = 'lobby'; go('play'); } }, icon('cards'), 'Next draft')),
      h('pre', { class: 'share-pre', 'aria-label': 'Share card preview', text: shareCard(d, { streak: r.streak }) })),
    h('div', { class: 'stack' },
      h('section', { class: 'panel panel-pad' },
        h('div', { class: 'panel-title-row' }, h('div', {}, h('span', { class: 'panel-kicker', text: 'Trophies this run' }), h('h2', { text: achs.length ? `${achs.length} earned` : 'None this time' })), h('a', { class: 'link-btn', href: '#trophies', text: 'All trophies' })),
        achs.length ? h('div', { class: 'ach-grid' }, achEls) : h('p', { text: 'Beat the prediction, land within 0.25 s of it, or build JS Spec to start collecting.' })),
      h('section', { class: 'panel panel-pad' },
        h('div', { class: 'panel-title-row' }, h('div', {}, h('span', { class: 'panel-kicker', text: 'On your real board' }), h('h2', { text: `#${r.placement.overall} overall · #${r.placement.classPos} in ${r.placement.cls}` }))),
        matsumi))));

  if (animate && r.beat) confetti();
}

function renderRunForm(root, d) {
  const input = h('input', { class: 'time-input', id: 'real-time', inputmode: 'decimal', autocomplete: 'off', placeholder: formatTime(d.prediction.ms), 'aria-describedby': 'time-hint', 'aria-label': 'Your real Matsumi time' });
  const preview = h('div', { class: 'field-hint', id: 'time-hint', text: 'Type it however: 2:19.990, 2.19.990 or 139.99.' });
  input.addEventListener('input', () => {
    const ms = parseTime(input.value);
    preview.textContent = ms ? `${formatTime(ms)} → ${formatDelta(ms - d.prediction.ms)} vs the prediction` : 'Type it however: 2:19.990, 2.19.990 or 139.99.';
  });
  const logBtn = h('button', { type: 'submit', class: 'action-btn big' }, icon('flag'), 'Log it');
  // One request at a time: a double click (or Enter then a click) must not send the time twice.
  let sending = false;
  const busy = (on) => {
    sending = on;
    logBtn.disabled = on;
    input.readOnly = on;
    if (on) logBtn.setAttribute('aria-busy', 'true'); else logBtn.removeAttribute('aria-busy');
  };
  const submit = async (e) => {
    e.preventDefault();
    if (sending) return;
    const ms = parseTime(input.value);
    if (!ms) { shake(input); toast('That doesn\'t look like a time. Try 2:19.990.', true); input.focus(); return; }
    busy(true);
    try {
      const out = await api(`/api/drafts/${d.id}/result`, { method: 'POST', body: { time: input.value } });
      state.justResult = d.id;
      await refreshDrafts();
      await refreshStatus();
      if (out.fresh?.length) toast(`Unlocked: ${out.fresh.map((id) => ACHIEVEMENTS.find((a) => a.id === id)?.title).join(', ')}`);
      render();
    } catch (err) {
      // Already logged (another tab, or a request that got there first): just show the result.
      if (err.status === 409) {
        await refreshDrafts().catch(() => {});
        if (draftById(d.id)?.result) { await refreshStatus(); render(); return; }
      }
      toast(err.message, true);
    } finally {
      busy(false);
    }
  };
  root.replaceChildren(h('div', { class: 'run-grid' },
    h('section', { class: 'panel panel-pad' },
      h('span', { class: 'panel-kicker', text: 'Go set it for real' }),
      h('h2', { text: 'What did you run?' }),
      h('p', { text: `${d.game === 'respec' ? 'Make those changes to your build in the game' : 'Build it in the game'}, run Matsumi Climb, and type your time. The prediction is ${formatTime(d.prediction.ms)} ±${secs(d.prediction.bandMs)}.` }),
      h('form', { class: 'time-form', onsubmit: submit },
        input,
        logBtn),
      preview),
    h('section', { class: 'panel panel-pad' },
      h('span', { class: 'panel-kicker', text: 'The target' }),
      h('h2', { text: formatTime(d.prediction.ms) }),
      h('p', { text: `Beat it and the streak goes on. Inside ±${secs(d.prediction.bandMs)} counts as "in the band". Within 0.25 s and the model takes a bow.` }),
      h('ul', { class: 'parts' }, d.build.parts.map((x) => h('li', {}, h('span', { text: partLine(x) }), h('span', { text: `${signedPi(x.pi)} PI` })))),
      h('div', { class: 'result-actions' },
        h('button', { type: 'button', class: 'ghost-btn', onclick: () => go(`d/${d.id}/tune`) }, icon('wrench'), 'Starting tune'),
        h('button', { type: 'button', class: 'danger-btn', onclick: () => abandon(d) }, icon('trash'), d.mode === 'daily' ? 'Give up this daily' : 'Bin this draft')))));
  setTimeout(() => input.focus({ preventScroll: true }), 50);
}

/** The question before binning. A daily is given up, not wiped: it still uses that day's go. */
function abandonQuestion(d) {
  if (d.mode !== 'daily') return `Bin the ${d.car.car} draft? It won't count for anything.`;
  const which = d.date === state.status?.today ? 'today\'s' : `the ${d.date}`;
  const game = GAME_LABEL[d.game] ? `${GAME_LABEL[d.game]} ` : '';
  return `Give up ${which} ${game}daily?\n\nThe ${d.car.car} draft leaves your history and scores nothing, but it still counts as your one go: you can't play ${which} ${game}daily again.`;
}

async function abandon(d) {
  if (!window.confirm(abandonQuestion(d))) return;
  try {
    const out = await api(`/api/drafts/${d.id}`, { method: 'DELETE' });
    await refreshDrafts();
    await refreshStatus();
    go('play');
    toast(out.givenUp ? 'Daily given up. It still counts as your go for that day.' : 'Draft binned.');
  } catch (err) {
    toast(err.message, true);
  }
}

async function logToMatsumi(d) {
  const btn = $('#log-matsumi');
  if (btn) btn.disabled = true;
  try {
    await api(`/api/drafts/${d.id}/matsumi`, { method: 'POST' });
    await refreshDrafts();
    toast('Logged to your Matsumi board.');
    render();
  } catch (err) {
    toast(err.message, true);
    if (btn) btn.disabled = false;
  }
}

// ---------- history ----------

const HISTORY_KEY = 'js-spec-garage:history-filter';
const HISTORY_FILTERS = [['all', 'All'], ['respec', 'Re-spec'], ['stock', 'From stock'], ['waiting', 'Not run yet']];
/** Which drafts a History filter keeps. */
const keepFor = (filter) => (d) => (filter === 'respec' || filter === 'stock' ? d.game === filter : filter === 'waiting' ? !d.result : true);
const pct = (x) => `${Math.round(x * 100)}%`;
const achievementNames = (ids = []) => ids.map((id) => ACHIEVEMENTS.find((a) => a.id === id)).filter(Boolean);

async function renderHistory(root) {
  await refreshDrafts();
  const head = h('div', { class: 'page-head' }, h('div', {},
    h('div', { class: 'eyebrow', text: 'Every draft' }),
    h('h1', {}, 'The logbook'),
    h('p', { text: 'Every draft you locked in, newest first, and how the model\'s calls have held up against your real runs. Pick a car to see its prediction, tune and result.' })));
  if (!state.drafts.length) {
    root.replaceChildren(head, h('div', { class: 'panel empty' }, h('strong', { text: 'No drafts yet.' }), 'Deal yourself in from the ', h('a', { class: 'link-btn', href: '#play', text: 'garage' }), '. Lock in a build, run it, and your calling record starts here.'));
    return;
  }
  let filter = HISTORY_FILTERS.some(([id]) => id === store.get(HISTORY_KEY)) ? store.get(HISTORY_KEY) : 'all';
  const body = h('div', { class: 'stack' });
  const draw = () => {
    const shown = state.drafts.filter(keepFor(filter));
    body.replaceChildren(
      filter === 'waiting' || !shown.length ? null : recordPanel(callRecord(shown), filter),
      shown.length ? historyTable(shown) : h('div', { class: 'panel empty' }, h('strong', { text: 'Nothing here yet.' }), filter === 'waiting' ? 'Every draft you locked in has a real time.' : `No ${filter === 'stock' ? 'From stock' : 'Re-spec'} drafts so far.`));
  };
  const filters = h('div', { class: 'seg history-filter', role: 'radiogroup', 'aria-label': 'Show drafts' }, HISTORY_FILTERS.map(([id, label]) => {
    const n = state.drafts.filter(keepFor(id)).length;
    const r = h('input', { type: 'radio', name: 'history-filter', value: id, id: `hf-${id}` });
    r.checked = id === filter;
    r.addEventListener('change', () => { filter = id; store.set(HISTORY_KEY, id); draw(); });
    return h('label', { for: `hf-${id}` }, r, h('span', {}, label, h('b', { class: 'seg-count', text: String(n) })));
  }));
  draw();
  root.replaceChildren(head, filters, body);
}

/** "How good are the calls?": the band against its 8-in-10 aim, the typical miss, the lean and recent form. */
function recordPanel(rec, filter) {
  const scope = filter === 'respec' ? 'Re-spec' : filter === 'stock' ? 'From stock' : 'every game';
  const kicker = h('span', { class: 'panel-kicker', text: `The calling record, ${scope.toLowerCase()}` });
  if (!rec.runs) {
    return h('section', { class: 'panel panel-pad record', 'aria-labelledby': 'record-title' },
      kicker, h('h2', { id: 'record-title', text: 'No real runs yet' }), h('p', { class: 'record-verdict', text: rec.verdict }));
  }
  const best = rec.bestCall;
  const split = filter === 'all' && rec.byGame.respec && rec.byGame.stock
    ? h('p', { class: 'record-split' }, [['respec', 'Re-spec'], ['stock', 'From stock']].map(([g, label], i) => {
      const t = rec.byGame[g];
      return [i ? ' · ' : '', h('b', { text: label }), `: ${t.inBand} of ${t.runs} in the band, typical miss ${secs(t.typicalMissMs)}`];
    }))
    : null;
  const recent = rec.recent;
  const form = h('ol', { class: 'form-strip', 'aria-label': `Last ${recent.length} run${recent.length === 1 ? '' : 's'}, oldest first` }, recent.map((r) => {
    const size = Math.min(1, Math.abs(r.deltaMs) / (2 * r.bandMs));
    const li = h('li', { class: `form-bar ${r.beat ? 'beat' : 'missed'}${Math.abs(r.deltaMs) <= r.bandMs ? ' in-band' : ''}`, title: `${r.car}: ${formatDelta(r.deltaMs)} · ${r.grade}` },
      h('span', { class: 'visually-hidden', text: `${r.car}: ${formatDelta(r.deltaMs)}, ${r.grade.toLowerCase()}` }));
    li.style.setProperty('--size', size.toFixed(3));
    return li;
  }));
  return h('section', { class: 'panel panel-pad record', 'aria-labelledby': 'record-title' },
    kicker,
    h('h2', { id: 'record-title', text: `${rec.inBand} of ${rec.runs} run${rec.runs === 1 ? '' : 's'} inside the band` }),
    h('p', { class: 'record-verdict', text: [rec.verdict, rec.lean].filter(Boolean).join(' ') }),
    h('div', { class: 'metric-grid record-grid' },
      metric('In the band', pct(rec.inBandRate), 'The band aims for 80%'),
      metric('Typical miss', secs(rec.typicalMissMs), 'Median gap, real to predicted'),
      metric('Beat it', `${rec.beat} of ${rec.runs}`, `${pct(rec.beatRate)} of your runs`),
      metric('Accuracy', rec.avgAccuracy === null ? '—' : String(rec.avgAccuracy), 'Average, out of 100')),
    h('div', { class: 'record-row' },
      h('div', {},
        h('span', { class: 'panel-kicker', text: 'Recent form' }),
        form,
        h('small', { class: 'form-legend' }, h('span', { class: 'key beat' }), 'beat it ', h('span', { class: 'key missed' }), 'slower · taller is further off · solid is inside the band')),
      h('div', {},
        h('span', { class: 'panel-kicker', text: 'Grades' }),
        h('ul', { class: 'grade-list' }, Object.entries(rec.grades).map(([g, n]) => h('li', {}, h('span', { text: g }), h('b', { text: String(n) })))))),
    best ? h('p', { class: 'record-best' }, 'Best call: ', h('a', { class: 'link-btn', href: `#d/${best.id}/run`, text: best.car }), `, ${formatDelta(best.deltaMs)} (${best.grade.toLowerCase()}).`) : null,
    split);
}

function historyTable(drafts) {
  const rows = drafts.map((d) => {
    const r = d.result;
    const href = `#d/${d.id}/${r ? 'run' : 'predict'}`;
    const trophies = achievementNames(r?.achievements);
    // The car's name is the link (keyboard, screen readers); a click anywhere else on the row works too.
    return h('tr', { class: 'row', onclick: (e) => { if (!e.target.closest('a')) location.hash = href.slice(1); } },
      h('td', { class: 't h-when', text: d.date }),
      h('td', { class: 'h-mode' }, h('span', { class: d.mode === 'daily' ? 'tag hot' : 'tag', text: d.mode === 'daily' ? 'Daily' : 'Free' })),
      h('td', { class: 'h-game' }, gameTag(d.game)),
      h('td', { class: 'car' }, h('a', { class: 'row-link', href, text: d.car.car })),
      h('td', { class: 'h-target' }, classChip(d.cap.cls, d.cap.pi)),
      h('td', { class: 'h-build' }, piChip(draftWithRealPi(d).build)),
      h('td', { class: 't h-predicted', 'data-label': 'Predicted', text: `${formatTime(d.prediction.ms)} ±${secs(d.prediction.bandMs)}` }),
      h('td', { class: 't h-real', 'data-label': 'Real', text: r ? formatTime(r.realMs) : '—' }),
      h('td', { class: 'h-delta', 'data-label': 'Δ' }, r ? h('span', { class: r.beat ? 'd-good' : 'd-bad', text: formatDelta(r.deltaMs) }) : h('span', { class: 'tag', text: 'Not run' })),
      h('td', { class: 'icons', title: trophies.map((a) => a.title).join(', ') || null },
        trophies.length ? [h('span', { 'aria-hidden': 'true', text: trophies.map((a) => a.icon).join('') }), h('span', { class: 'visually-hidden', text: trophies.map((a) => a.title).join(', ') })] : null));
  });
  return h('section', { class: 'panel panel-pad' }, h('div', { class: 'table-wrap' }, h('table', { class: 'history drafts-table' },
    h('caption', { class: 'visually-hidden', text: 'Your drafts, newest first' }),
    h('thead', {}, h('tr', {}, ['Date', 'Mode', 'Game', 'Car', 'Target', 'Build', 'Predicted', 'Real', 'Δ', 'Trophies'].map((t) => h('th', { scope: 'col', text: t })))),
    h('tbody', {}, rows))));
}

// ---------- trophies ----------

async function renderTrophies(root) {
  await refreshStatus();
  const un = state.unlocked ?? {};
  const got = ACHIEVEMENTS.filter((a) => un[a.id]).length;
  root.replaceChildren(
    h('div', { class: 'page-head' }, h('div', {},
      h('div', { class: 'eyebrow', text: `${got} of ${ACHIEVEMENTS.length}` }),
      h('h1', {}, 'Trophy cabinet'),
      h('p', { text: 'Earned when you log a real run. Some reward beating the model, some reward being honest about it.' }))),
    h('div', { class: 'ach-grid' }, ACHIEVEMENTS.map((a) => {
      const u = un[a.id];
      const el = h('div', { class: `ach${u ? '' : ' locked'}` },
        h('span', { class: 'ach-icon', text: a.icon }),
        h('div', {}, h('strong', { text: a.title }), h('small', { text: u ? `${a.how} First: ${new Date(u.first).toLocaleDateString('en-GB')}.` : a.how })),
        u && u.count > 1 ? h('span', { class: 'ach-count', text: `×${u.count}` }) : null);
      el.style.animation = 'none';
      return el;
    })));
}

// ---------- about the model ----------

async function renderModel(root) {
  root.replaceChildren(h('div', { class: 'loading' }, h('span', { class: 'spinner' }), 'Fitting the curve…'));
  let data;
  try {
    data = await api('/api/model');
  } catch (err) {
    root.replaceChildren(h('div', { class: 'notice bad' }, icon('flag'), h('div', { text: err.message })));
    return;
  }
  const { model, curve } = data;
  const m = model.metrics;
  root.replaceChildren(
    h('div', { class: 'page-head' }, h('div', {},
      h('div', { class: 'eyebrow', text: `Fitted on ${model.n} real runs` }),
      h('h1', {}, 'About the model'),
      h('p', { text: 'How a build becomes a Matsumi time, and how wrong it is on your real runs. No black boxes: everything here is in lib/model.mjs.' }))),
    h('div', { class: 'model-grid' },
      h('div', { class: 'stack' }, h('section', { class: 'panel panel-pad' },
        h('div', { class: 'panel-title-row' }, h('div', {}, h('span', { class: 'panel-kicker', text: 'Time against PI' }), h('h2', { text: 'Your board and the fitted curve' }))),
        h('div', { class: 'legend' }, h('span', {}, h('i'), 'Real runs'), h('span', {}, h('i', { class: 'line' }), 'Fitted curve (median isotonic)'), h('span', {}, h('i', { class: 'area' }), '±80% band')),
        modelChart(model, curve),
        h('details', { class: 'table-view' }, h('summary', { text: 'Show the runs as a table' }),
          h('div', { class: 'table-wrap' }, h('table', { class: 'adj-table' },
            h('thead', {}, h('tr', {}, ['Car', 'PI', 'Time', 'Off by'].map((t) => h('th', { text: t })))),
            h('tbody', {}, model.points.slice().sort((a, b) => a.t - b.t).map((p) => h('tr', {},
              h('td', { text: p.car }), h('td', { class: 'mono', text: String(p.pi) }), h('td', { class: 'mono', text: formatTime(p.t * 1000) }), h('td', { class: 'mono', text: `${p.res > 0 ? '+' : '−'}${Math.abs(p.res).toFixed(2)}s` })))))))),
      h('section', { class: 'panel panel-pad prose' },
        h('span', { class: 'panel-kicker', text: 'How it works' }),
        h('p', {}, h('strong', { text: '1. The curve. ' }), 'Time against PI on every run on your board, fitted with median isotonic regression: pool-adjacent-violators, pooling by median. It can only go down as PI goes up, and one slow sleeper build can\'t drag it around. Straight lines join the fitted blocks.'),
        h('p', {}, h('strong', { text: '2. The adjustments. ' }), 'Percentage nudges for drivetrain, power-to-weight balance, tyres, aero and handling balance, listed below. Your board has no drivetrain or power data, so these are documented priors, not fitted.'),
        h('p', {}, h('strong', { text: '3. The band. ' }), 'The 80th percentile of how far off the curve was on the 20 runs nearest in PI (leave-one-out), never under 0.75 s, plus half of whatever the adjustments moved the time. Sparse classes get wider bands.'),
        h('p', {}, h('strong', { text: '4. Re-spec. ' }), 'A re-spec starts from the build\'s real time, not the curve. It moves by the curve\'s slope across the PI change (smoothed over 40 PI, so it can never go the wrong way) and by the change in adjustments between the build as it was and as it is now. The band is tighter because your real run already holds what the curve can\'t know (the car, the tune, you): what\'s left is run-to-run noise (0.6 s) and slope error that grows with the change (0.03 s per PI), never wider than a fresh car\'s band.'),
        h('p', {}, h('strong', { text: '5. From stock. ' }), 'The car starts at its real stock PI (from the FH6 list or your stock specs) and the call is the curve at the finished build\'s PI plus the adjustments. If the car has never been on your board, that\'s all there is to go on, and the page says so.'),
        h('p', {}, 'Honest note: a straight line has a similar mean miss (it wins on a couple of big outliers), but the isotonic curve has the smaller typical miss and follows the board where it bends, like the jump from R to X.'))),
      h('div', { class: 'stack' },
        h('section', { class: 'panel panel-pad' },
          h('div', { class: 'panel-title-row' }, h('div', {}, h('span', { class: 'panel-kicker', text: 'Error on your real runs' }), h('h2', { text: 'How wrong is it?' }))),
          h('div', { class: 'metric-grid' },
            metric('Typical miss', `±${m.looMedianAe.toFixed(2)}s`, 'Median, leave-one-out: each run predicted without itself'),
            metric('Mean miss', `±${m.looMae.toFixed(2)}s`, `${m.looMaePct.toFixed(1)}% of the run time, leave-one-out`),
            metric('80% of runs', `≤ ${m.looP80.toFixed(2)}s`, 'Leave-one-out'),
            metric('Band coverage', `${Math.round(m.bandCoverage * 100)}%`, 'Runs inside their own ± band (target 80%)'),
            metric('In-sample', `±${m.inSampleMae.toFixed(2)}s`, 'Mean miss on the data it was fitted on (flatters it)'),
            metric('Straight line', `±${m.linearLooMae.toFixed(2)}s`, 'A least-squares line, leave-one-out, for comparison'),
            metric('Ignoring PI', `±${m.flatLooMae.toFixed(2)}s`, 'Just guessing the median time'),
            metric('Bias', `${m.looBias > 0 ? '+' : ''}${m.looBias.toFixed(2)}s`, 'Median signed miss: + means runs were slower than called'),
            m.anchorPairs ? metric('Anchored on repeats', `±${m.anchorMae.toFixed(2)}s`, `${m.anchorPairs} pairs of runs of the same car (plain curve: ±${m.anchorCurveMae.toFixed(2)}s). They're different builds of the car, so this is a tough test of anchoring, not the re-spec band.`) : null)))),
    h('section', { class: 'panel panel-pad' },
      h('span', { class: 'panel-kicker', text: 'The adjustments' }),
      // On a phone each row stacks, with the column name above each cell (data-label, see app.css).
      h('div', { class: 'table-wrap' }, h('table', { class: 'adj-table adj-stack' },
        h('thead', {}, h('tr', {}, ['What', 'Effect on time', 'Why'].map((t) => h('th', { text: t })))),
        h('tbody', {}, [
          ['AWD', '−0.8% (A and below) · −0.6% S1 · −0.3% S2 · 0 R/X', 'Traction out of hairpins on a climb'],
          ['FWD', '+0.6% to +1.8% with power', 'The fronts steer and drive'],
          ['Power-to-weight', '+12 × ln(ratio ÷ 1.05)², max +2%', 'Ratio = hp/t ÷ the typical 35·e^(PI/320). Too much bogs grip, too little bogs uphill'],
          ['Tyres', 'Street +1.5% · Sport +0.6% · Semi 0 · Slick −0.5% · Rally +2%', 'Grip beyond what PI counts. Your board is mostly semis'],
          ['Aero', 'None: 0 to +1.0% by class · Full: +0.1% low class to −0.8% at X', 'Downforce pays from S2 up'],
          ['Balance', 'Rotation 5+: +0.8% · −2 or less: +0.5%', 'Spinning or washing wide'],
          ['JS Spec', '−0.4%', 'Front grip, rear problems: the build you drive best'],
          ['Cap', 'Total held to ±6%', 'So the curve stays the boss'],
          ['Re-spec', 'Only the change between the old and new build', 'Your real time already has the old build\'s nudges in it'],
        ].map((row) => h('tr', {}, row.map((c, i) => h('td', { class: i === 1 ? 'mono' : '', 'data-label': ['What', 'Effect on time', 'Why'][i], text: c })))))))),
  );
}

function modelChart(model, curve) {
  const W = 760;
  const H = 420;
  // Room for the larger axis labels a phone gets (app.css scales the text up under 560px, where the
  // chart is drawn at under half size).
  const M = { l: 72, r: 30, t: 12, b: 54 };
  const pis = model.points.map((p) => p.pi);
  const ts = model.points.map((p) => p.t);
  const x0 = Math.floor((Math.min(...pis) - 20) / 50) * 50;
  const x1 = 1000;
  const yMin = Math.floor((Math.min(...ts) - 5) / 10) * 10;
  const yMax = Math.ceil((Math.max(...ts) + 5) / 10) * 10;
  const X = (pi) => M.l + ((pi - x0) / (x1 - x0)) * (W - M.l - M.r);
  const Y = (t) => M.t + (1 - (t - yMin) / (yMax - yMin)) * (H - M.t - M.b);
  const svg = s('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Scatter of ${model.n} Matsumi runs, time against PI, with the fitted curve. Times fall from about ${formatTime(Math.max(...ts) * 1000)} to ${formatTime(Math.min(...ts) * 1000)} as PI rises.` });
  const grid = s('g', { class: 'grid' });
  const axis = s('g', { class: 'axis' });
  const ystep = yMax - yMin > 60 ? 20 : 10;
  // Every other label is "minor": a phone hides those so the bigger text doesn't collide.
  for (let t = yMin, i = 0; t <= yMax; t += ystep, i++) {
    grid.append(s('line', { x1: M.l, x2: W - M.r, y1: Y(t), y2: Y(t) }));
    axis.append(s('text', { class: i % 2 ? 'minor' : null, x: M.l - 8, y: Y(t), 'text-anchor': 'end', 'dominant-baseline': 'middle' }, formatTime(t * 1000).replace(/\.000$/, '')));
  }
  for (let pi = Math.ceil(x0 / 100) * 100; pi <= x1; pi += 100) {
    axis.append(s('text', { x: X(Math.min(pi, 999)), y: H - M.b + 8, 'text-anchor': 'middle', 'dominant-baseline': 'hanging' }, String(Math.min(pi, 999))));
  }
  axis.append(s('text', { class: 'axis-title', x: (M.l + W - M.r) / 2, y: H - 4, 'text-anchor': 'middle' }, 'PI'));
  const seg = curve.filter((p) => p.pi >= x0);
  const bandPath = `M${seg.map((p) => `${X(p.pi).toFixed(1)},${Y(p.t + p.band).toFixed(1)}`).join('L')}L${seg.slice().reverse().map((p) => `${X(p.pi).toFixed(1)},${Y(p.t - p.band).toFixed(1)}`).join('L')}Z`;
  const line = `M${seg.map((p) => `${X(p.pi).toFixed(1)},${Y(p.t).toFixed(1)}`).join('L')}`;
  svg.append(grid, axis, s('path', { class: 'band', d: bandPath }), s('path', { class: 'curve', d: line }));
  const dots = s('g');
  const hits = s('g');
  const wrap = h('div', { class: 'chart-wrap' });
  const tip = h('div', { class: 'tooltip', hidden: true });
  model.points.forEach((p) => {
    const dot = s('circle', { class: 'dot', cx: X(p.pi).toFixed(1), cy: Y(p.t).toFixed(1), r: 4.5 });
    const hit = s('circle', { class: 'dot hit', cx: X(p.pi).toFixed(1), cy: Y(p.t).toFixed(1), r: 10 });
    hit.addEventListener('pointerenter', () => {
      dot.classList.add('active');
      tip.replaceChildren(h('b', { text: p.car }), h('span', { text: `${p.class} ${p.pi} · ${formatTime(p.t * 1000)}` }), h('span', { text: `curve was ${p.res > 0 ? 'faster' : 'slower'} by ${Math.abs(p.res).toFixed(2)}s` }));
      tip.hidden = false;
      const rect = svg.getBoundingClientRect();
      const k = rect.width / W;
      const left = X(p.pi) * k;
      tip.style.left = `${Math.min(rect.width - 180, Math.max(0, left + 12))}px`;
      tip.style.top = `${Math.max(0, Y(p.t) * k - 60)}px`;
    });
    hit.addEventListener('pointerleave', () => { dot.classList.remove('active'); tip.hidden = true; });
    dots.append(dot);
    hits.append(hit);
  });
  svg.append(dots, hits);
  wrap.append(svg, tip);
  return wrap;
}

// ---------- stock specs: the dialog ----------

/**
 * "What's the stock class and PI of the …?" A native <dialog>: Esc closes it, focus stays inside.
 * Checked with the same validateStockSpec the server uses, then saved.
 */
function openSpecDialog({ car = '', stockPi = '', drivetrain = 'RWD', drivetrainSource = '', hp = '', kg = '', fromList = false, editableName = false, onSaved }) {
  $('dialog.spec-dialog')?.remove();
  const err = h('p', { class: 'form-error', role: 'alert' });
  const field = (id, label, input, hint) => h('label', { class: 'field', for: id }, h('span', {}, label, hint ? h('small', { text: ` ${hint}` }) : null), input);
  const nameIn = h('input', { id: 'spec-car', autocomplete: 'off', maxlength: '120', value: car });
  const piIn = h('input', { id: 'spec-pi', inputmode: 'numeric', autocomplete: 'off', maxlength: '3', placeholder: 'e.g. 712', value: stockPi === null ? '' : String(stockPi) });
  const clsIn = h('select', { id: 'spec-class' }, h('option', { value: '', text: 'Class' }), CLASSES.map((c) => h('option', { value: c, text: c })));
  const syncClass = () => { const n = Number(piIn.value); if (Number.isInteger(n) && n >= 100 && n <= 999) clsIn.value = classForPi(n); };
  piIn.addEventListener('input', syncClass);
  syncClass();
  const dtWrap = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Drivetrain' }, DRIVETRAIN_CHOICES.map((dt) => {
    const r = h('input', { type: 'radio', name: 'spec-dt', value: dt, id: `spec-dt-${dt}` });
    r.checked = dt === drivetrain;
    return h('label', { for: `spec-dt-${dt}` }, r, h('span', { text: dt }));
  }));
  const hpIn = h('input', { id: 'spec-hp', inputmode: 'numeric', autocomplete: 'off', placeholder: 'optional', value: hp ? String(hp) : '' });
  const kgIn = h('input', { id: 'spec-kg', inputmode: 'numeric', autocomplete: 'off', placeholder: 'optional', value: kg ? String(kg) : '' });
  const fields = { car: nameIn, stockPi: piIn, stockClass: clsIn, drivetrain: dtWrap, hp: hpIn, kg: kgIn };
  const dlg = h('dialog', { class: 'spec-dialog', 'aria-labelledby': 'spec-title' });
  const close = () => dlg.close();
  const submit = async (e) => {
    e.preventDefault();
    const input = { car: nameIn.value, stockPi: piIn.value, stockClass: clsIn.value, drivetrain: $('input[name="spec-dt"]:checked', dlg)?.value ?? '', hp: hpIn.value, kg: kgIn.value };
    const v = validateStockSpec(input);
    Object.values(fields).forEach((el) => el.removeAttribute('aria-invalid'));
    if (!v.ok) {
      err.textContent = v.error;
      const bad = fields[v.field];
      bad?.setAttribute('aria-invalid', 'true');
      (v.field === 'drivetrain' ? $('input', dtWrap) : bad)?.focus();
      return;
    }
    try {
      const { spec } = await api('/api/stock-specs', { method: 'POST', body: v.spec });
      close();
      toast(`Saved: ${spec.car} is ${spec.stockClass} ${spec.stockPi} ${spec.drivetrain} stock.`);
      await refreshStatus();
      onSaved?.(spec);
    } catch (e2) {
      err.textContent = e2.message;
    }
  };
  const guess = drivetrainSource === 'guess';
  dlg.append(h('form', { class: 'spec-form', onsubmit: submit, novalidate: true },
    h('div', { class: 'spec-head' },
      h('span', { class: 'panel-kicker', text: 'Stock specs' }),
      h('h2', { id: 'spec-title', text: editableName ? 'Add a car\'s stock specs' : `What's the stock class and PI of the ${car}?` }),
      h('p', { text: fromList ? 'Pre-filled from the FH6 list. Fix anything that\'s wrong, especially a drivetrain marked with a ?.' : '(from the game\'s car menu, before any upgrades)' })),
    editableName ? field('spec-car', 'Car', nameIn) : null,
    h('div', { class: 'spec-row' }, field('spec-pi', 'Stock PI', piIn), field('spec-class', 'Class', clsIn)),
    h('div', { class: 'field' }, h('span', {}, 'Drivetrain', guess ? h('small', { text: ' (guessed: check it)' }) : null), dtWrap),
    h('div', { class: 'spec-row' }, field('spec-hp', 'Power', hpIn, 'hp'), field('spec-kg', 'Weight', kgIn, 'kg')),
    err,
    h('div', { class: 'result-actions' },
      h('button', { type: 'submit', class: 'action-btn' }, icon('flag'), 'Save stock specs'),
      h('button', { type: 'button', class: 'ghost-btn', onclick: close }, 'Cancel'))));
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  (editableName && !car ? nameIn : piIn).focus();
  return dlg;
}

// ---------- stock specs: the page ----------

async function renderStock(root) {
  root.replaceChildren(h('div', { class: 'loading' }, h('span', { class: 'spinner' }), 'Opening the spec book…'));
  const data = await api('/api/stock-specs');
  const fh6 = data.fh6;
  const reload = () => renderStock(root);
  const when = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

  const getBtn = h('button', { type: 'button', class: 'action-btn', onclick: () => importFh6(getBtn) }, icon('upload'), fh6.available ? 'Update the FH6 car list' : 'Get the FH6 car list');
  const fileIn = h('input', { type: 'file', id: 'fh6-file', class: 'visually-hidden', accept: '.html,.htm,.json,.txt,text/html,application/json' });
  fileIn.addEventListener('change', () => { if (fileIn.files[0]) importFh6(null, fileIn.files[0]); });
  const results = h('div', { class: 'fh6-results', 'aria-live': 'polite' });
  const search = h('input', { type: 'search', id: 'fh6-q', placeholder: fh6.available ? 'Find a car in the list, e.g. Giulia' : 'Get the list first', disabled: !fh6.available || null, autocomplete: 'off', 'aria-label': 'Find a car in the FH6 list' });
  let timer;
  search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const q = search.value.trim();
      if (q.length < 2) { results.replaceChildren(); return; }
      const { matches } = await api(`/api/fh6?q=${encodeURIComponent(q)}`);
      results.replaceChildren(...(matches.length ? matches.map((c) => h('div', { class: 'spec-item' },
        classChip(c.spec ? c.spec.stockClass : c.stockClass, c.spec ? c.spec.stockPi : c.stockPI),
        h('div', { class: 'grow' }, h('strong', { text: c.name }), h('small', { text: [c.type, c.country].filter(Boolean).join(' · ') })),
        dtTag(c.spec ? { drivetrain: c.spec.drivetrain, drivetrainSource: 'player' } : c),
        h('button', { type: 'button', class: 'ghost-btn', onclick: () => openSpecDialog({ car: c.name, stockPi: c.spec?.stockPi ?? c.stockPI, drivetrain: c.spec?.drivetrain ?? c.drivetrain, drivetrainSource: c.spec ? 'player' : c.drivetrainSource, hp: c.spec?.hp ?? '', kg: c.spec?.kg ?? '', fromList: !c.spec, onSaved: reload }) }, c.spec ? 'Edit' : 'Fix'))) : [h('p', { class: 'muted', text: 'No car in the list matches that.' })]));
    }, 180);
  });

  const listPanel = h('section', { class: 'panel panel-pad' },
    h('span', { class: 'panel-kicker', text: 'The FH6 car list' }),
    h('h2', { text: fh6.available ? `${num(fh6.count)} cars on this PC` : 'Not downloaded yet' }),
    h('p', { text: fh6.available
      ? `Fetched ${when(fh6.fetchedAt)} from ${fh6.source}${fh6.sourceUpdated ? ` (the list says "Updated ${fh6.sourceUpdated}")` : ''}. From stock deals any of these with no typing: stock class and PI come from the list, the drivetrain is guessed from the name.`
      : 'Get the official list once and From stock can deal any of its cars with no typing. If forza.net blocks the download, save the page from your browser and import the file.' }),
    h('div', { class: 'result-actions' }, getBtn, h('label', { class: 'ghost-btn', for: 'fh6-file' }, icon('copy'), 'Import a saved page'), fileIn),
    h('small', { class: 'fine', text: 'Car list © Microsoft. It is downloaded from forza.net onto this PC only (data/fh6-cars.json, never in git), and only when you click. Also: npm run fh6.' }),
    h('div', { class: 'fh6-search' }, search, results));

  const specRows = data.specs.map((sp) => h('tr', {},
    h('td', { class: 'car' }, sp.car, sp.onBoard ? h('span', { class: 'tag', title: 'This car is on your Matsumi board', text: 'Board' }) : null),
    h('td', {}, classChip(sp.stockClass, sp.stockPi)),
    h('td', { text: sp.drivetrain }),
    h('td', { class: 'mono', text: sp.hp ? `${num(sp.hp)} hp` : '—' }),
    h('td', { class: 'mono', text: sp.kg ? `${num(sp.kg)} kg` : '—' }),
    h('td', { class: 'row-actions' },
      h('button', { type: 'button', class: 'ghost-btn', 'aria-label': `Edit ${sp.car}`, onclick: () => openSpecDialog({ car: sp.car, stockPi: sp.stockPi, drivetrain: sp.drivetrain, drivetrainSource: 'player', hp: sp.hp ?? '', kg: sp.kg ?? '', onSaved: reload }) }, 'Edit'),
      h('button', { type: 'button', class: 'danger-btn', 'aria-label': `Delete ${sp.car}`, onclick: async () => {
        if (!window.confirm(`Forget the stock specs for the ${sp.car}?`)) return;
        try { await api(`/api/stock-specs?car=${encodeURIComponent(sp.car)}`, { method: 'DELETE' }); toast('Stock specs removed.'); await refreshStatus(); reload(); } catch (e) { toast(e.message, true); }
      } }, icon('trash')))));

  const mine = h('section', { class: 'panel panel-pad' },
    h('div', { class: 'panel-title-row' },
      h('div', {}, h('span', { class: 'panel-kicker', text: 'Your stock specs' }), h('h2', { text: data.specs.length ? `${data.specs.length} car${data.specs.length === 1 ? '' : 's'}` : 'None yet' })),
      h('button', { type: 'button', class: 'ghost-btn', onclick: () => openSpecDialog({ editableName: true, onSaved: reload }) }, icon('wrench'), 'Add a car')),
    data.specs.length
      ? h('div', { class: 'table-wrap' }, h('table', { class: 'history specs' },
        h('thead', {}, h('tr', {}, ['Car', 'Stock', 'Drive', 'Power', 'Weight', ''].map((t) => h('th', { scope: 'col', text: t })))),
        h('tbody', {}, specRows)))
      : h('p', { text: 'Your own entries win over the FH6 list, so this is also where a corrected drivetrain lives.' }));

  const missing = h('section', { class: 'panel panel-pad' },
    h('span', { class: 'panel-kicker', text: 'Your board cars without stock specs' }),
    h('h2', { text: data.missing.length ? `${data.missing.length} to go` : 'All done' }),
    h('p', { text: 'Their board PI is a modified build, not stock. Add specs here, or let From stock ask you when one is dealt.' }),
    h('div', { class: 'spec-list' }, data.missing.map((c) => h('div', { class: 'spec-item' },
      h('div', { class: 'grow' }, h('strong', { text: c.car }), h('small', { text: `On your board at ${c.board.class} ${c.board.pi}${c.fh6 ? ` · FH6 list: ${c.fh6.stockClass} ${c.fh6.stockPi} stock` : ''}` })),
      h('button', { type: 'button', class: 'ghost-btn', onclick: () => openSpecDialog({ car: c.car, stockPi: c.fh6?.stockPi ?? '', drivetrain: c.drivetrain, drivetrainSource: c.drivetrainSource, fromList: !!c.fh6, onSaved: reload }) }, 'Add specs')))));

  root.replaceChildren(
    h('div', { class: 'page-head' }, h('div', {},
      h('div', { class: 'eyebrow', text: 'Real stock numbers' }),
      h('h1', {}, 'Stock specs'),
      h('p', { text: 'What each car is like before any upgrades: stock class, PI and drivetrain, plus power and weight if you know them. From stock deals use these and the FH6 list.' }))),
    h('div', { class: 'stock-grid' }, h('div', { class: 'stack' }, listPanel), h('div', { class: 'stack' }, mine, missing)));
}

// ---------- settings ----------

async function renderSettings(root) {
  await refreshStatus();
  const st = state.status;
  const cap = await api('/api/capture').catch(() => null);
  if (!st) {
    root.replaceChildren(h('div', { class: 'notice bad' }, icon('flag'), h('div', { text: 'The Garage server isn\'t answering.' })));
    return;
  }
  const toggle = h('input', { type: 'checkbox', id: 'set-matsumi', 'aria-describedby': 'set-matsumi-help' });
  toggle.checked = !!st.settings.matsumiLogging;
  toggle.addEventListener('change', async () => {
    try {
      const { settings } = await api('/api/settings', { method: 'PUT', body: { matsumiLogging: toggle.checked } });
      state.status.settings = settings;
      toast(settings.matsumiLogging ? 'Matsumi logging on. You still choose run by run.' : 'Matsumi logging off.');
    } catch (err) {
      toggle.checked = !toggle.checked;
      toast(err.message, true);
    }
  });
  root.replaceChildren(
    h('div', { class: 'page-head' }, h('div', {},
      h('div', { class: 'eyebrow', text: 'This PC' }),
      h('h1', {}, 'Settings'))),
    h('div', { class: 'stack' },
      h('section', { class: 'panel panel-pad' },
        h('div', { class: 'switch-row' },
          h('div', {}, h('label', { for: 'set-matsumi' }, h('strong', { text: 'Matsumi logging' })),
            h('p', { id: 'set-matsumi-help', text: 'Off by default. When it\'s on, each finished draft gets an "Also log this run to Matsumi" button. Nothing is ever sent unless you click that button for that run. Matsumi has to be running.' })),
          h('span', { class: 'switch' }, toggle, h('i')))),
      cap ? capturePanel(cap) : null,
      h('section', { class: 'panel panel-pad' },
        h('span', { class: 'panel-kicker', text: 'Connections' }),
        h('dl', { class: 'kv' },
          h('dt', { text: 'Matsumi board' }), h('dd', { text: st.board.available ? `${st.board.runs} runs, ${st.board.cars} cars, from ${st.board.source === 'api' ? st.matsumiUrl : 'its runs file (Matsumi not running)'}` : st.board.reason }),
          h('dt', { text: 'Matsumi URL' }), h('dd', { text: st.matsumiUrl }),
          h('dt', { text: 'Tune maths' }), h('dd', { text: st.tune.available ? 'Loaded from JS SPEC // TUNE' : st.tune.reason }),
          h('dt', { text: 'Tune URL' }), h('dd', { text: st.tune.url })),
        h('div', { class: 'result-actions' }, h('button', { type: 'button', class: 'ghost-btn', onclick: async () => { state.status = await api('/api/status?fresh=1'); updateChrome(); render(); toast('Board re-read.'); } }, icon('reset'), 'Re-read the board'))),
      h('section', { class: 'panel panel-pad' },
        h('span', { class: 'panel-kicker', text: 'Keyboard' }),
        h('div', { class: 'keys-list' },
          h('kbd', { text: 'R' }), h('span', { text: 'Re-spec mode (in the garage)' }),
          h('kbd', { text: 'S' }), h('span', { text: 'From-stock mode (in the garage)' }),
          h('kbd', { text: 'D' }), h('span', { text: 'Daily draft (from the garage)' }),
          h('kbd', { text: 'F' }), h('span', { text: 'Free draft / re-deal' }),
          h('kbd', { text: '1–5' }), h('span', { text: 'Pick a card from your hand' }),
          h('kbd', { text: 'Enter' }), h('span', { text: 'Draft the picked car' }),
          h('kbd', { text: 'L' }), h('span', { text: 'Lock in the build and predict' }),
          h('kbd', { text: 'Esc' }), h('span', { text: 'Back a step' }),
          h('kbd', { text: 'Tab ←→' }), h('span', { text: 'Move between parts and choose options' }))),
      h('p', { class: 'muted', text: 'Animations follow your system\'s "reduce motion" setting.' })));
}

// ---------- data capture: telemetry and parts data (js-spec-idm#32) ----------
// Collecting only. Nothing here changes Garage's prices or predictions. On the phone (over the
// tailnet) these pages are read-only: the server refuses changes, and the buttons are hidden.

const readOnly = () => !!state.status?.viewer?.remote;
/** replaceChildren, skipping the null/false of a hidden part (replaceChildren would print "null"). */
const fill = (el, ...kids) => el.replaceChildren(...kids.filter((k) => k !== null && k !== undefined && k !== false));
const when = (iso) => (iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—');
const signed = (n, digits = 0) => (n === null || n === undefined ? '—' : `${n > 0 ? '+' : n < 0 ? '−' : '±'}${Math.abs(n).toLocaleString('en-GB', { maximumFractionDigits: digits })}`);
let captureTimer = null;
window.addEventListener('hashchange', () => { clearInterval(captureTimer); captureTimer = null; });

/** "POWER +18 hp" style text for an effect object. */
function effectText(e) {
  if (!e) return '—';
  if ('hp' in e) return `${signed(e.hp)} hp`;
  if ('kg' in e) return `${signed(e.kg, 1)} kg`;
  if ('cm' in e) return `${signed(e.cm, 1)} cm ride height`;
  if ('s' in e) return `${signed(e.s, 2)} s shift`;
  if ('grip' in e) return `${signed(e.grip, 2)} grip`;
  return '—';
}

function telemetryLine(t) {
  if (!t) return 'Telemetry status unknown.';
  if (t.error) return t.error;
  if (!t.enabled) return 'Off. Switch it on in Settings.';
  if (!t.listening) return 'Starting…';
  const last = t.lastPacketAt ? `last packet ${when(t.lastPacketAt)}` : 'no packets yet: check Data Out in FH6';
  return `Listening on ${t.address}:${t.port} · ${t.packetsPerSec} packets/s · ${last}`;
}

function screenshotLine(s) {
  if (!s) return '';
  if (s.ocr === 'unavailable') return 'Screenshot reading needs Windows\' built-in OCR, which isn\'t available here. Type values in below instead.';
  if (s.error) return s.error;
  if (!s.enabled) return 'Off. Switch it on in Settings.';
  const c = s.counts ?? {};
  return `Watching ${s.folder} for screenshots since ${when(s.since)} · read ${c.read ?? 0} (saved ${c.saved ?? 0}, need a look ${c.review ?? 0}, not the upgrade shop ${c.notShop ?? 0})${s.ocrProblem ? ` · OCR problem: ${s.ocrProblem}` : ''}`;
}

// ---- Telemetry page ----

async function renderTelemetry(root) {
  root.replaceChildren(h('div', { class: 'loading' }, h('span', { class: 'spinner' }), 'Tuning in…'));
  await refreshStatus();
  const head = h('div', { class: 'page-head' }, h('div', {},
    h('div', { class: 'eyebrow', text: 'From FH6 Data Out' }),
    h('h1', {}, 'Telemetry'),
    h('p', { text: 'Every build FH6\'s Data Out showed while you drove for more than 2 seconds: car, class, PI, drivetrain and the most power and torque seen. Power is what the car made at that moment, so floor it on a straight to get its peak.' })));
  const statusEl = h('p', { class: 'status-line', 'aria-live': 'polite' });
  const body = h('div', { class: 'stack' });
  const draw = async () => {
    let data;
    try { data = await api('/api/telemetry'); } catch (err) { statusEl.textContent = err.message; return; }
    statusEl.textContent = telemetryLine(data.status);
    statusEl.classList.toggle('bad', !!data.status.error);
    const last = data.status.lastCar;
    const rows = data.sightings.map((s) => h('tr', {},
      h('td', { class: 't', text: when(s.lastSeen) }),
      h('td', { class: 'car' }, s.car ? s.car.car : h('span', { class: 'muted', text: `Ordinal ${s.ordinal}` }),
        s.car?.source === 'built-in' ? h('span', { class: 'tag guess', title: 'Known ordinal shipped with Garage', text: 'Known' }) : null),
      h('td', {}, classChip(s.carClass, s.pi)),
      h('td', { text: s.drivetrain }),
      h('td', { class: 'mono', text: String(s.cylinders) }),
      h('td', { class: 'mono', text: s.peakHp ? `${num(s.peakHp)} hp` : '—' }),
      h('td', { class: 'mono', text: s.peakTorqueNm ? `${num(s.peakTorqueNm)} Nm` : '—' }),
      h('td', { class: 'mono', text: `×${s.seen}` }),
      h('td', { class: 'row-actions' }, readOnly() ? null : h('button', { type: 'button', class: 'ghost-btn', onclick: () => openOrdinalDialog(s.ordinal, s.car?.car ?? '', draw) }, s.car?.source === 'linked' ? 'Change car' : 'Link car'))));
    fill(body,
      last ? h('section', { class: 'panel panel-pad' },
        h('span', { class: 'panel-kicker', text: data.status.raceOn ? 'Driving now' : 'Last car seen' }),
        h('h2', { text: last.car?.car ?? `Car ordinal ${last.ordinal}` }),
        h('p', {}, classChip(last.carClass, last.pi), ` ${last.drivetrain} · ${last.cylinders} cylinders · ordinal ${last.ordinal}`)) : null,
      h('section', { class: 'panel panel-pad' },
        h('span', { class: 'panel-kicker', text: `Build sightings: ${data.sightings.length}` }),
        data.sightings.length
          ? h('div', { class: 'table-wrap' }, h('table', { class: 'history capture-table' },
            h('thead', {}, h('tr', {}, ['Last seen', 'Car', 'PI', 'Drive', 'Cylinders', 'Peak power', 'Peak torque', 'Seen', ''].map((t) => h('th', { scope: 'col', text: t })))),
            h('tbody', {}, rows)))
          : h('p', { text: data.status.enabled ? 'Nothing yet. Drive for a few seconds with Data Out on.' : 'Nothing yet. Switch telemetry on in Settings, then drive.' })));
  };
  root.replaceChildren(head, statusEl, body);
  await draw();
  clearInterval(captureTimer);
  captureTimer = setInterval(() => { if (route().view === 'telemetry' && !document.querySelector('dialog[open]')) draw(); }, 2000);
}

/** Link a Data Out car ordinal to a car in the FH6 list, once. */
function openOrdinalDialog(ordinal, current, onSaved) {
  $('dialog.spec-dialog')?.remove();
  const err = h('p', { class: 'form-error', role: 'alert' });
  const results = h('div', { class: 'fh6-results', 'aria-live': 'polite' });
  const search = h('input', { type: 'search', id: 'ord-q', autocomplete: 'off', placeholder: 'e.g. Ferrari J50', value: current, 'aria-label': 'Find the car in the FH6 list' });
  const dlg = h('dialog', { class: 'spec-dialog', 'aria-labelledby': 'ord-title' });
  const close = () => dlg.close();
  let timer;
  const find = async () => {
    const q = search.value.trim();
    if (q.length < 2) { results.replaceChildren(); return; }
    try {
      const data = await api(`/api/fh6?q=${encodeURIComponent(q)}`);
      if (!data.available) { results.replaceChildren(h('p', { class: 'muted', text: 'Get the FH6 car list first, on the Stock specs page.' })); return; }
      results.replaceChildren(...(data.matches.length ? data.matches.map((c) => h('div', { class: 'spec-item' },
        classChip(c.stockClass, c.stockPI),
        h('div', { class: 'grow' }, h('strong', { text: c.name }), h('small', { text: [c.type, c.country].filter(Boolean).join(' · ') })),
        h('button', { type: 'button', class: 'ghost-btn', onclick: async () => {
          try {
            await api('/api/telemetry/ordinals', { method: 'POST', body: { ordinal, car: c.name } });
            close();
            toast(`Ordinal ${ordinal} is the ${c.name}.`);
            onSaved?.();
          } catch (e) { err.textContent = e.message; }
        } }, 'This one'))) : [h('p', { class: 'muted', text: 'No car in the list matches that.' })]));
    } catch (e) { err.textContent = e.message; }
  };
  search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(find, 180); });
  dlg.append(h('div', { class: 'spec-form' },
    h('div', { class: 'spec-head' },
      h('span', { class: 'panel-kicker', text: 'Link a car' }),
      h('h2', { id: 'ord-title', text: `Which car is ordinal ${ordinal}?` }),
      h('p', { text: 'Data Out sends a number for each car, not its name. Pick it once from the FH6 list and Garage remembers it (data/ordinals.json).' })),
    h('div', { class: 'fh6-search' }, search, results),
    err,
    h('div', { class: 'result-actions' },
      current ? h('button', { type: 'button', class: 'danger-btn', onclick: async () => {
        try { await api(`/api/telemetry/ordinals?ordinal=${ordinal}`, { method: 'DELETE' }); close(); onSaved?.(); } catch (e) { err.textContent = e.message; }
      } }, 'Forget my link') : null,
      h('button', { type: 'button', class: 'ghost-btn', onclick: close }, 'Cancel'))));
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  search.focus();
  if (current) find();
}

// ---- Parts data page ----

async function renderParts(root) {
  root.replaceChildren(h('div', { class: 'loading' }, h('span', { class: 'spinner' }), 'Reading the price tags…'));
  await refreshStatus();
  const data = await api('/api/parts');
  const ro = readOnly();
  const reload = () => renderParts(root);
  const shots = data.status.screenshots;
  const form = manualForm(reload);

  const carPanels = data.cars.map((c) => h('section', { class: 'panel panel-pad' },
    h('div', { class: 'panel-title-row' },
      h('div', {}, h('span', { class: 'panel-kicker', text: `${c.parts.length} part${c.parts.length === 1 ? '' : 's'} seen` }), h('h2', {}, c.car, ' ', classChip(c.stockClass, c.stockPi))),
      h('small', { class: 'muted', text: `Garage compares as ${c.assumed.drivetrain}, ${aspirationLabel(c.assumed.aspiration).toLowerCase()}` })),
    h('div', { class: 'table-wrap' }, h('table', { class: 'history capture-table parts-table' },
      h('thead', {}, h('tr', {}, ['Part', 'Level', 'Price', 'Effect', 'PI with it', 'Seen', 'Garage now', 'Real minus Garage'].map((t) => h('th', { scope: 'col', text: t })))),
      h('tbody', {}, c.parts.map((p) => {
        const o = p.latest ?? {};
        const g = p.garage;
        return h('tr', {},
          h('td', { class: 'car', text: p.part }),
          h('td', { text: p.level || '—' }),
          h('td', { class: 'mono', text: o.priceCr === null || o.priceCr === undefined ? '—' : cr(o.priceCr) }),
          h('td', { class: 'mono', text: effectText(o.effect), title: o.note ?? '' }),
          h('td', {}, o.piAfter ? classChip(o.classAfter, o.piAfter) : '—', ' ', h('span', { class: 'mono', text: o.piDelta === null || o.piDelta === undefined ? '' : signedPi(o.piDelta) })),
          h('td', { class: 'mono', title: p.observations.map((x) => `${when(x.at)} · ${x.source}${x.file ? ` · ${x.file}` : ''}`).join('\n'), text: `×${p.count} · ${o.source ?? ''}` }),
          h('td', {}, g ? [h('span', { class: 'mono', text: `${cr(g.credits)} · ${signedPi(g.pi)}` }), h('small', { class: 'block muted', text: `${g.categoryLabel}: ${g.label}` }), g.lumped ? h('span', { class: 'tag guess', title: 'Garage prices the whole category as one part', text: 'Whole category' }) : null] : h('span', { class: 'muted', text: 'Not in Garage' })),
          h('td', { class: 'mono gap-cell' }, p.gap ? [
            h('span', { class: p.gap.credits === null ? '' : Math.abs(p.gap.credits) > 1500 ? 'd-bad' : 'd-good', text: p.gap.credits === null ? '—' : `${signed(p.gap.credits)} CR` }),
            h('span', { class: p.gap.pi === null ? '' : Math.abs(p.gap.pi) > 3 ? 'd-bad' : 'd-good', text: p.gap.pi === null ? '' : ` · ${signedPi(p.gap.pi)} PI` }),
          ] : '—'));
      }))))));

  // Every real PI saved on a build, next to what Garage predicted for it (js-spec-idm#90). Recorded
  // for the model rework in #32 only: Garage's PI maths doesn't use it.
  const pairPanels = (data.piPairs ?? []).map((g) => h('section', { class: 'panel panel-pad' },
    h('div', { class: 'panel-title-row' },
      h('div', {}, h('span', { class: 'panel-kicker', text: `Real PI against Garage: ${g.rows.length} BUILD${g.rows.length === 1 ? '' : 'S'}` }), h('h2', { text: g.car })),
      h('small', { class: 'muted', text: g.meanGap === null ? 'Every reading cleared' : `Game − Garage, on average: ${signed(g.meanGap, 1)} PI` })),
    h('div', { class: 'table-wrap' }, h('table', { class: 'history capture-table pairs-table' },
      h('thead', {}, h('tr', {}, ['Saved', 'Parts fitted', 'Garage said', 'Game', 'Gap', 'From'].map((t) => h('th', { scope: 'col', text: t })))),
      h('tbody', {}, g.rows.map((r) => h('tr', { class: r.cleared ? 'cleared' : '', title: r.cleared ? 'Cleared afterwards: left out of the average' : '' },
        h('td', { class: 't', text: when(r.at) }),
        h('td', { class: 'parts-fitted', text: r.parts?.length ? r.parts.map((p) => p.label).join(', ') : 'Stock' }),
        h('td', {}, classChip(r.predictedCls, r.predictedPi)),
        h('td', {}, classChip(r.realCls, r.realPi)),
        h('td', { class: `mono ${Math.abs(r.gap) > 3 ? 'd-bad' : 'd-good'}`, text: signedPi(r.gap) }),
        h('td', { class: 'mono', text: `${r.source === 'telemetry' ? 'Data Out' : 'typed in'}${r.cleared ? ' · cleared' : ''}` }))))))));

  const review = data.review.length ? h('section', { class: 'panel panel-pad' },
    h('span', { class: 'panel-kicker', text: `Needs a look: ${data.review.length}` }),
    h('p', { text: 'The reader wasn\'t sure about these screenshots, so nothing was saved from them. Check the values and save, or dismiss.' }),
    h('div', { class: 'spec-list' }, data.review.map((r) => h('div', { class: 'spec-item' },
      h('div', { class: 'grow' },
        h('strong', { text: [r.parsed.car, r.parsed.level, r.parsed.part].filter(Boolean).join(' · ') || r.file }),
        h('small', { text: `${r.file} · ${when(r.at)} · ${r.parsed.priceCr !== null ? cr(r.parsed.priceCr) : 'no price'} · ${r.parsed.piAfter ? `PI ${r.parsed.piAfter}` : 'no PI'}` }),
        h('small', { class: 'form-error', text: r.reasons.join(' ') })),
      ro ? null : h('button', { type: 'button', class: 'ghost-btn', onclick: () => form.fill(r) }, 'Check and save'),
      ro ? null : h('button', { type: 'button', class: 'danger-btn', 'aria-label': `Dismiss ${r.file}`, onclick: async () => {
        try { await api(`/api/parts/review/${encodeURIComponent(r.id)}`, { method: 'DELETE' }); reload(); } catch (e) { toast(e.message, true); }
      } }, icon('trash')))))) : null;

  root.replaceChildren(
    h('div', { class: 'page-head' }, h('div', {},
      h('div', { class: 'eyebrow', text: 'Real part prices' }),
      h('h1', {}, 'Parts data'),
      h('p', { text: 'Real FH6 prices and PI, one part at a time on the stock car, read from your upgrade-shop screenshots or typed in. The last column is how far Garage\'s current model is off. Collecting only: Garage\'s prices don\'t change yet.' }))),
    h('p', { class: `status-line${shots.error ? ' bad' : ''}`, text: screenshotLine(shots) }),
    h('div', { class: 'stack' }, review, ...carPanels, ...pairPanels, ro ? null : form.el));
}

/** The manual "paste values" form: the fallback when OCR isn't available, and for fixing a screenshot. */
function manualForm(onSaved) {
  const err = h('p', { class: 'form-error', role: 'alert' });
  const field = (id, label, input) => h('label', { class: 'field', for: id }, h('span', { text: label }), input);
  const inp = (id, attrs = {}) => h('input', { id, autocomplete: 'off', ...attrs });
  const f = {
    car: inp('pm-car', { maxlength: '120', placeholder: '2017 Ferrari J50' }),
    stockPi: inp('pm-stock', { inputmode: 'numeric', maxlength: '3', placeholder: '772' }),
    part: inp('pm-part', { maxlength: '120', placeholder: 'Intake' }),
    level: inp('pm-level', { maxlength: '40', placeholder: 'Race' }),
    priceCr: inp('pm-price', { inputmode: 'numeric', placeholder: '1800' }),
    piAfter: inp('pm-pi', { inputmode: 'numeric', maxlength: '3', placeholder: '775' }),
    effectKind: h('select', { id: 'pm-kind' }, [['', 'No number'], ['hp', 'Power (hp)'], ['kg', 'Weight (kg)'], ['cm', 'Ride height (cm)'], ['s', 'Shift time (s)'], ['grip', 'Grip']].map(([v, t]) => h('option', { value: v, text: t }))),
    effectValue: inp('pm-eff', { inputmode: 'decimal', placeholder: '+18' }),
  };
  let reviewId = '';
  const title = h('h2', { text: 'Type in a part' });
  const submit = async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value]));
    if (reviewId) body.reviewId = reviewId;
    try {
      await api('/api/parts', { method: 'POST', body });
      toast(`Saved: ${body.level} ${body.part} on the ${body.car}.`);
      onSaved();
    } catch (e2) { err.textContent = e2.message; }
  };
  const el = h('section', { class: 'panel panel-pad', id: 'parts-form' }, h('form', { class: 'spec-form flat', onsubmit: submit, novalidate: true },
    h('div', {}, h('span', { class: 'panel-kicker', text: 'Paste values' }), title,
      h('p', { text: 'One part fitted to the stock car: its price, its effect and the PI shown with just that part. Use this when a screenshot can\'t be read.' })),
    h('div', { class: 'spec-row' }, field('pm-car', 'Car', f.car), field('pm-stock', 'Stock PI', f.stockPi)),
    h('div', { class: 'spec-row' }, field('pm-part', 'Part', f.part), field('pm-level', 'Level', f.level)),
    h('div', { class: 'spec-row' }, field('pm-price', 'Price (CR)', f.priceCr), field('pm-pi', 'PI with the part', f.piAfter)),
    h('div', { class: 'spec-row' }, field('pm-kind', 'Effect', f.effectKind), field('pm-eff', 'Amount', f.effectValue)),
    err,
    h('div', { class: 'result-actions' }, h('button', { type: 'submit', class: 'action-btn' }, icon('flag'), 'Save part'))));
  const fill = (r) => {
    const p = r.parsed;
    reviewId = r.id;
    title.textContent = `Check ${r.file}`;
    f.car.value = p.car ?? ''; f.stockPi.value = p.stockPi ?? ''; f.part.value = p.part ?? ''; f.level.value = p.level ?? '';
    f.priceCr.value = p.priceCr ?? ''; f.piAfter.value = p.piAfter ?? '';
    const [kind, val] = Object.entries(p.effect ?? {})[0] ?? ['', ''];
    f.effectKind.value = kind; f.effectValue.value = val === '' ? '' : String(val);
    el.scrollIntoView({ behavior: reduced() ? 'auto' : 'smooth', block: 'start' });
    f.car.focus();
  };
  return { el, fill };
}

// ---- Settings: the capture panel ----

/** YYYY-MM-DD in local time, for a date input. */
const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** "Read older screenshots": also read screenshots taken since a date, up to 30 days back (PC only). */
function backfillForm(c, draw) {
  const today = new Date();
  const earliest = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 30);
  const dayIn = h('input', { type: 'date', id: 'set-since', min: isoDay(earliest), max: isoDay(today), value: isoDay(today) });
  const btn = h('button', { type: 'submit', class: 'ghost-btn' }, icon('clock'), 'Read older screenshots');
  return h('form', { class: 'inline-form', onsubmit: async (e) => {
    e.preventDefault();
    btn.disabled = true;
    toast('Reading screenshots… this can take a while for a lot of them.');
    try {
      const n = await api('/api/capture/backfill', { method: 'POST', body: { since: dayIn.value } });
      draw(n);
      const b = n.backfill;
      toast(`Read ${b.read} screenshot${b.read === 1 ? '' : 's'}: ${b.saved} saved, ${b.review} to check, ${b.notShop} not the upgrade shop.`);
    } catch (err) {
      toast(err.message, true);
    } finally {
      btn.disabled = false;
    }
  } },
  h('label', { class: 'field', for: 'set-since' }, h('span', { text: 'Also read screenshots taken since (up to 30 days back; already-read ones are skipped)' }), dayIn),
  btn);
}

function capturePanel(cap) {
  const ro = readOnly();
  const panel = h('section', { class: 'panel panel-pad' });
  const draw = (c) => {
    const t = c.settings.telemetry;
    const sh = c.settings.screenshots;
    const put = async (body, msg) => {
      try { const next = await api('/api/capture/settings', { method: 'PUT', body }); draw(next); if (msg) toast(msg(next)); await refreshStatus(); } catch (e) { toast(e.message, true); draw(c); }
    };
    const telToggle = h('input', { type: 'checkbox', id: 'set-telemetry', 'aria-describedby': 'set-telemetry-help', disabled: ro || null });
    telToggle.checked = t.enabled;
    telToggle.addEventListener('change', () => put({ telemetry: { enabled: telToggle.checked } }, (n) => (n.telemetry.listening ? `Listening on 127.0.0.1:${n.telemetry.port}.` : n.telemetry.error || 'Telemetry off.')));
    const portIn = h('input', { id: 'set-port', inputmode: 'numeric', maxlength: '5', value: String(t.port), disabled: ro || null });
    const shotToggle = h('input', { type: 'checkbox', id: 'set-shots', 'aria-describedby': 'set-shots-help', disabled: ro || c.screenshots.ocr === 'unavailable' || null });
    shotToggle.checked = sh.enabled;
    shotToggle.addEventListener('change', () => put({ screenshots: { enabled: shotToggle.checked } }, (n) => (n.screenshots.watching ? 'Watching for new screenshots.' : n.screenshots.error || 'Screenshot reading off.')));
    const folderIn = h('input', { id: 'set-folder', maxlength: '260', value: sh.folder, placeholder: c.screenshots.folderIsDefault ? c.screenshots.folder : 'Game Bar\'s Captures folder', disabled: ro || null });
    fill(panel,
      h('span', { class: 'panel-kicker', text: 'Data capture (real FH6 prices and PI)' }),
      ro ? h('p', { class: 'muted', text: 'Read-only here: change these on the PC.' }) : null,
      h('div', { class: 'switch-row' },
        h('div', {}, h('label', { for: 'set-telemetry' }, h('strong', { text: 'FH6 Data Out telemetry' })),
          h('p', { id: 'set-telemetry-help', text: 'Off by default. Listens on 127.0.0.1 only, for the packets FH6 sends when Data Out is on. Records each build you drive (car, class, PI, drivetrain, peak power and torque) on the Telemetry page. Nothing is sent to the game.' }),
          h('p', { class: 'status-line', text: telemetryLine(c.telemetry) })),
        h('span', { class: 'switch' }, telToggle, h('i'))),
      h('form', { class: 'inline-form', onsubmit: (e) => { e.preventDefault(); put({ telemetry: { port: portIn.value } }, (n) => `Port set to ${n.settings.telemetry.port}.`); } },
        h('label', { class: 'field', for: 'set-port' }, h('span', { text: 'Port (the same as "Data Out IP Port" in FH6)' }), portIn),
        ro ? null : h('button', { type: 'submit', class: 'ghost-btn' }, 'Save port')),
      h('div', { class: 'switch-row' },
        h('div', {}, h('label', { for: 'set-shots' }, h('strong', { text: 'Read upgrade-shop screenshots' })),
          h('p', { id: 'set-shots-help', text: 'Off by default. Reads new screenshots in the folder below with Windows\' built-in OCR and saves the part, price, effect and PI to the Parts data page. Only screenshots taken after you switch it on, or since the date you pick below; they are never moved or deleted.' }),
          h('p', { class: 'status-line', text: screenshotLine(c.screenshots) })),
        h('span', { class: 'switch' }, shotToggle, h('i'))),
      h('form', { class: 'inline-form', onsubmit: (e) => { e.preventDefault(); put({ screenshots: { folder: folderIn.value } }, (n) => `Screenshot folder: ${n.screenshots.folder || 'none'}.`); } },
        h('label', { class: 'field', for: 'set-folder' }, h('span', { text: 'Screenshot folder (blank = Game Bar\'s Videos\\Captures)' }), folderIn),
        ro ? null : h('button', { type: 'submit', class: 'ghost-btn' }, 'Save folder'),
        ro || !c.screenshots.watching ? null : h('button', { type: 'button', class: 'ghost-btn', onclick: async () => {
          try { const n = await api('/api/capture/scan', { method: 'POST' }); draw(n); toast('Folder checked.'); } catch (e) { toast(e.message, true); }
        } }, icon('reset'), 'Check now')),
      ro || c.screenshots.ocr === 'unavailable' ? null : backfillForm(c, draw));
  };
  draw(cap);
  return panel;
}

// ---------- keyboard ----------

document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const tag = e.target?.tagName;
  const typing = tag === 'INPUT' && !['radio', 'checkbox'].includes(e.target.type) || tag === 'TEXTAREA' || tag === 'SELECT';
  if (typing || document.querySelector('dialog[open]')) return;
  const r = route();
  if (r.view !== 'play') return;
  const k = e.key;
  if (state.phase === 'lobby') {
    if (k === 'd' || k === 'D') { e.preventDefault(); startDeal('daily'); }
    if (k === 'f' || k === 'F') { e.preventDefault(); startDeal('free'); }
    if (k === 'r' || k === 'R') { e.preventDefault(); setGame('respec'); }
    if (k === 's' || k === 'S') { e.preventDefault(); setGame('stock'); }
    return;
  }
  if (state.phase === 'deal') {
    if (/^[1-5]$/.test(k) && Number(k) <= state.deal.hand.length) { e.preventDefault(); selectCard(Number(k) - 1); }
    else if (k === 'Enter' && state.selected >= 0 && !e.target.closest?.('button:not(.car-card)')) { e.preventDefault(); draftSelected(); }
    else if ((k === 'f' || k === 'F') && state.deal.mode === 'free') { e.preventDefault(); startDeal('free'); }
    else if (k === 'Escape') { state.phase = 'lobby'; savePlay(); go('play'); }
    return;
  }
  if (state.phase === 'build') {
    if (k === 'l' || k === 'L') { e.preventDefault(); lockIn(); }
    else if (k === 'Escape') { state.phase = 'deal'; savePlay(); go('play'); }
  }
});

$('#top-daily').addEventListener('click', () => { if (route().view !== 'play') location.hash = 'play'; startDeal('daily'); });

// ---------- boot ----------

(async () => {
  await refreshStatus();
  const remembered = state.status?.settings?.game ?? store.get(GAME_KEY);
  state.game = remembered === 'stock' ? 'stock' : 'respec';
  state.opts = { ...NO_OPTS, ...(store.get(OPTS_KEY) ?? {}) };
  loadPlay();
  try {
    await refreshDrafts();
  } catch (err) {
    toast(err.message, true);
  }
  render();
})();

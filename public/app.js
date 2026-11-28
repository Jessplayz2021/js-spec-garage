// JS SPEC // GARAGE DRAFT - browser app. No framework, no build step.
// Everything is built with createElement/textContent. There is no innerHTML anywhere, so
// nothing from your board (car names) or typed in can ever be read as markup.
import { resolveOptions, computeBuild, checkChoice, stockChoices, limitsOf, aspirationLabel, JS_SPEC } from '/lib/garage.mjs';
import { formatTime, parseTime } from '/lib/time.mjs';
import { ACHIEVEMENTS, shareCard, formatDelta } from '/lib/achievements.mjs';

// ---------- state ----------

const PLAY_KEY = 'js-spec-garage:play';
const REDUCED = window.matchMedia('(prefers-reduced-motion: reduce)');

const state = {
  status: null,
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
};

const VIEWS = {
  play: { title: 'DRAFT', render: renderPlay },
  draft: { title: 'DRAFT', render: renderDraft },
  history: { title: 'HISTORY', render: renderHistory },
  trophies: { title: 'TROPHIES', render: renderTrophies },
  model: { title: 'ABOUT THE MODEL', render: renderModel },
  settings: { title: 'SETTINGS', render: renderSettings },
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

function dtTag(car) {
  const guessed = car.drivetrainSource && car.drivetrainSource !== 'recorded';
  return h('span', {
    class: `tag${guessed ? ' guess' : ''}`,
    title: car.drivetrainSource === 'notes' ? 'Drivetrain read from your run notes' : guessed ? 'Your board has no drivetrain for this car, so this is a guess from the name' : 'Drivetrain recorded on your board',
  }, guessed ? `${car.drivetrain}?` : car.drivetrain);
}

async function api(path, { method = 'GET', body } = {}) {
  const headers = {};
  if (method !== 'GET') headers['x-garage'] = '1';
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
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
  const colours = ['#f2a65a', '#ffd27a', '#9fd987', '#8fb3d9', '#f4f3f2', '#d9893e'];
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

// Browser storage is a convenience only: it keeps an unfinished deal across a reload.
function savePlay() {
  try {
    localStorage.setItem(PLAY_KEY, JSON.stringify({ phase: state.phase, deal: state.deal, selected: state.selected, choices: state.choices, played: state.played }));
  } catch { /* private window or storage blocked: fine */ }
}
function loadPlay() {
  try {
    const p = JSON.parse(localStorage.getItem(PLAY_KEY) ?? 'null');
    if (!p || !p.deal || !Array.isArray(p.deal.hand)) return;
    if (p.deal.mode === 'daily' && p.deal.date !== state.status?.today) return; // yesterday's daily has gone
    state.deal = p.deal;
    state.phase = ['deal', 'build'].includes(p.phase) ? p.phase : 'lobby';
    state.selected = Number.isInteger(p.selected) && p.selected < p.deal.hand.length ? p.selected : -1;
    state.choices = { ...stockChoices(), ...(p.choices ?? {}) };
    state.played = p.played ?? null;
    if (state.phase === 'build' && state.selected < 0) state.phase = 'deal';
  } catch { /* ignore a bad save */ }
}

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
  $('#nav-count').textContent = sum ? String(sum.drafts).padStart(2, '0') : '';
  $('#nav-trophies').textContent = `${Object.keys(state.unlocked ?? {}).length}/${ACHIEVEMENTS.length}`;
  $('#nav-streak').textContent = sum?.streak ? `🔥${sum.streak}` : '';
  const top = $('#top-summary');
  top.replaceChildren();
  if (sum && sum.drafts) {
    top.append('Streak ', h('b', { text: String(sum.streak) }), ' · best beat ', h('b', { text: sum.bestBeat ?? '—' }), ` · ${sum.finished}/${sum.drafts} run`);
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
  const title = r.view === 'draft' ? r.tab.toUpperCase() : VIEWS[r.view].title;
  $('#crumb').textContent = title;
  document.title = `${title[0]}${title.slice(1).toLowerCase()} · JS SPEC // GARAGE DRAFT`;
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
  const steps = [['deal', 'DEAL'], ['build', 'BUILD'], ['predict', 'PREDICT'], ['tune', 'TUNE'], ['run', 'RUN']];
  const idx = steps.findIndex(([id]) => id === current);
  return h('ol', { class: 'stepper', 'aria-label': 'Draft steps' }, steps.map(([id, label], i) => {
    const cls = `step${i < idx ? ' done' : ''}${i === idx ? ' current' : ''}`;
    const inner = [h('b', { text: String(i + 1).padStart(2, '0') }), h('span', { text: label })];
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

async function startDeal(mode) {
  if (state.busy) return;
  const st = state.status;
  if (!st?.board.available) return toast('No Matsumi board to draft from. Start Matsumi or check Settings.', true);
  state.busy = true;
  try {
    const data = await api(`/api/deal?mode=${mode}`);
    if (mode === 'daily' && data.played) {
      go(`d/${data.played}/${draftById(data.played)?.result ? 'run' : 'predict'}`);
      toast('You\'ve already drafted today\'s daily. Here it is.');
      return;
    }
    state.deal = data.deal;
    state.played = data.played;
    state.selected = -1;
    state.choices = stockChoices();
    state.phase = 'deal';
    savePlay();
    go('play');
  } catch (err) {
    toast(err.message, true);
  } finally {
    state.busy = false;
  }
}

function renderLobby(root) {
  const st = state.status;
  const sum = state.summary ?? { drafts: 0, finished: 0, streak: 0, bestBeat: null, bestStreak: 0 };
  const today = st?.today ?? '';
  const prettyDate = today ? new Date(`${today}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : '';
  const dailyDraft = st?.dailyPlayed ? draftById(st.dailyPlayed) : null;
  const pending = state.drafts.filter((d) => !d.result);
  const done = state.drafts.filter((d) => d.result);
  const beatRate = done.length ? `${Math.round((done.filter((d) => d.result.beat).length / done.length) * 100)}%` : '—';

  const kids = [
    h('div', { class: 'page-head' },
      h('div', {},
        h('div', { class: 'eyebrow', text: `GARAGE DRAFT / ${state.drafts.length ? `DRAFT #${state.drafts.length + 1}` : 'FIRST DRAFT'}` }),
        h('h1', {}, 'Draft it. Build it. ', h('span', { text: 'Beat the prediction.' })),
        h('p', { text: 'You get a budget, a PI cap and a hand of cars off your own Matsumi board. Spend wisely, lock in, and the model calls your Matsumi Climb time. Then go and set it for real.' }))),
  ];

  if (!st) kids.push(h('div', { class: 'notice bad' }, icon('flag'), h('div', { text: 'The Garage server isn\'t answering. Is START-GARAGE.bat still open?' })));
  else if (!st.board.available) kids.push(h('div', { class: 'notice bad' }, icon('flag'), h('div', {}, h('strong', { text: 'No Matsumi board to draft from. ' }), st.board.reason, ' Start JS SPEC // MATSUMI (START-MATSUMI.bat) and reload.')));
  else if (st.board.source === 'file') kids.push(h('div', { class: 'notice' }, icon('flag'), h('div', { text: `Matsumi isn't running, so your board was read straight from its runs file (read-only). Drafting works; logging runs to Matsumi needs it running.` })));

  kids.push(h('div', { class: 'lobby-grid' },
    h('button', { type: 'button', class: 'mode-card daily', onclick: () => startDeal('daily'), disabled: !st?.board.available },
      h('div', { class: 'mode-art' }, icon('calendar')),
      h('div', { class: 'mode-kicker' }, icon('calendar'), 'DAILY DRAFT'),
      h('div', { class: 'mode-title', text: prettyDate || 'Today' }),
      h('div', { class: 'mode-sub', text: 'One deal per day, seeded from the date. Same board, same day, same cards: settle it with your mates.' }),
      h('div', { class: 'mode-foot' },
        dailyDraft ? h('span', { class: 'tag good', text: dailyDraft.result ? `DONE ${formatDelta(dailyDraft.result.deltaMs)}` : 'LOCKED IN · NOT RUN YET' }) : h('span', { class: 'tag hot', text: 'NOT PLAYED' }),
        h('kbd', { text: 'D' }),
        h('span', { class: 'mode-go' }, dailyDraft ? 'View' : 'Deal me in', icon('arrow')))),
    h('button', { type: 'button', class: 'mode-card free', onclick: () => startDeal('free'), disabled: !st?.board.available },
      h('div', { class: 'mode-art' }, icon('dice')),
      h('div', { class: 'mode-kicker' }, icon('dice'), 'FREE DRAFT'),
      h('div', { class: 'mode-title', text: 'Random deal' }),
      h('div', { class: 'mode-sub', text: 'A fresh random seed every time. Practise the meta, chase streaks, find the cheap PI.' }),
      h('div', { class: 'mode-foot' }, h('kbd', { text: 'F' }), h('span', { class: 'mode-go' }, 'Shuffle up', icon('arrow')))),
  ));

  kids.push(h('div', { class: 'stat-strip' },
    h('div', { class: 'stat' }, h('span', { text: 'DRAFTS' }), h('strong', { text: String(sum.drafts) })),
    h('div', { class: 'stat' }, h('span', { text: 'BEAT RATE' }), h('strong', { text: beatRate })),
    h('div', { class: 'stat' }, h('span', { text: 'STREAK' }), h('strong', { class: sum.streak ? 'accent' : '', text: sum.streak ? `🔥 ${sum.streak}` : '0' })),
    h('div', { class: 'stat' }, h('span', { text: 'BEST BEAT' }), h('strong', { class: sum.bestBeat ? 'accent' : '', text: sum.bestBeat ?? '—' }))));

  if (!state.drafts.length) {
    kids.push(h('section', { class: 'how-strip', 'aria-label': 'How it plays' }, [
      ['01', 'DEAL', 'A class cap, a budget and 3-5 cars off your own board.'],
      ['02', 'BUILD', 'Buy parts. Stay under the cap and the budget. Chase the JS zone.'],
      ['03', 'PREDICT', 'The model calls your Matsumi time and where it lands on the board.'],
      ['04', 'RUN IT', 'Set it for real, log the time, beat the call, collect trophies.'],
    ].map(([n, t, d]) => h('div', { class: 'how' }, h('b', { text: n }), h('strong', { text: t }), h('span', { text: d })))));
  }

  if (state.deal && state.phase === 'lobby') {
    kids.push(h('div', { class: 'notice' }, icon('cards'), h('div', {}, 'You have an unfinished deal. ', h('button', { type: 'button', class: 'link-btn', onclick: () => { state.phase = state.selected >= 0 ? 'build' : 'deal'; go('play'); }, text: 'Pick it back up' }))));
  }

  if (pending.length) {
    kids.push(h('section', { class: 'panel panel-pad' },
      h('div', { class: 'panel-title-row' }, h('div', {}, h('span', { class: 'panel-kicker', text: 'WAITING FOR A REAL RUN' }), h('h2', { text: 'Go set these for real' }))),
      h('div', { class: 'pending-list' }, pending.map((d) => h('div', { class: 'pending' },
        classChip(d.build.piClass, d.build.pi),
        h('div', { class: 'grow' }, h('strong', { text: d.car.car }), h('small', { text: `${d.mode === 'daily' ? `Daily ${d.date}` : 'Free draft'} · predicted ${formatTime(d.prediction.ms)} ±${secs(d.prediction.bandMs)}` })),
        h('button', { type: 'button', class: 'ghost-btn', onclick: () => go(`d/${d.id}/tune`) }, icon('wrench'), 'Tune'),
        h('button', { type: 'button', class: 'action-btn', onclick: () => go(`d/${d.id}/run`) }, icon('flag'), 'Log time'))))));
  }
  root.replaceChildren(...kids);
}

function renderDeal(root) {
  const d = state.deal;
  const cards = d.hand.map((c, i) => {
    const pw = Math.round(c.hp / (c.kg / 1000));
    return h('button', {
      type: 'button', class: 'car-card', 'aria-pressed': String(state.selected === i), 'data-i': i,
      'aria-label': `${i + 1}: ${c.car}, ${c.baseClass} ${c.basePi}, ${c.drivetrain}, ${c.hp} horsepower, ${c.kg} kilograms`,
      onclick: () => selectCard(i),
      ondblclick: () => { selectCard(i); draftSelected(); },
    },
    h('span', { class: 'card-pick', text: 'PICKED' }),
    h('div', { class: 'card-top' }, h('span', { class: 'card-key', text: String(i + 1) }), classChip(c.baseClass, c.basePi), dtTag(c), h('span', { class: 'tag', text: aspirationLabel(c.aspiration) === 'Naturally aspirated' ? 'NA' : aspirationLabel(c.aspiration).toUpperCase() })),
    h('div', { class: 'card-name', text: c.car }),
    h('div', { class: 'card-layout', text: layoutLine(c) }),
    h('div', { class: 'card-stats' },
      h('div', {}, h('span', { text: 'POWER' }), h('b', { text: `${num(c.hp)}` })),
      h('div', {}, h('span', { text: 'KG' }), h('b', { text: num(c.kg) })),
      h('div', {}, h('span', { text: 'HP/T' }), h('b', { text: String(pw) }))),
    h('div', { class: 'card-board' }, 'Your board:', h('b', { text: formatTime(c.board.timeMs) }), classChip(c.board.class, c.board.pi), c.runCount > 1 ? h('span', { text: `${c.runCount} runs` }) : null));
  });
  cards.forEach((c, i) => c.style.setProperty('--i', i));
  const sel = d.hand[state.selected];
  root.replaceChildren(
    stepper('deal'),
    h('div', { class: 'page-head' },
      h('div', {},
        h('div', { class: 'eyebrow', text: d.mode === 'daily' ? `DAILY DRAFT / ${d.date}` : `FREE DRAFT / SEED ${d.seed}` }),
        h('h1', {}, 'Pick your ', h('span', { text: 'car.' })),
        h('p', { text: 'Every car comes from your Matsumi board, detuned under the cap. Lower base PI means more room to build, but also more to buy.' })),
      h('div', { class: 'head-actions' },
        h('button', { type: 'button', class: 'ghost-btn', onclick: () => { state.phase = 'lobby'; savePlay(); go('play'); } }, icon('back'), 'Lobby'),
        d.mode === 'free' ? h('button', { type: 'button', class: 'ghost-btn', onclick: () => startDeal('free') }, icon('dice'), 'Re-deal') : null)),
    h('div', { class: 'deal-strip' },
      h('div', { class: 'deal-chip cap' }, h('span', { text: 'PI CAP' }), h('strong', {}, d.cap.label)),
      h('div', { class: 'deal-chip' }, h('span', { text: 'BUDGET' }), h('strong', {}, num(d.budget), h('em', { text: 'CR' }))),
      h('div', { class: 'deal-chip' }, h('span', { text: 'HAND' }), h('strong', {}, String(d.hand.length), h('em', { text: 'cars' })))),
    h('div', { class: 'hand', role: 'group', 'aria-label': 'Your hand' }, cards),
    h('div', { class: 'deal-actions' },
      h('button', { type: 'button', class: 'action-btn big', id: 'draft-it', disabled: !sel, onclick: draftSelected }, icon('wrench'), sel ? `Draft the ${sel.car}` : 'Pick a car first'),
      h('span', { class: 'hint' }, h('kbd', { text: '1' }), '–', h('kbd', { text: String(d.hand.length) }), ' pick · ', h('kbd', { text: 'Enter' }), ' draft · ', h('kbd', { text: 'Esc' }), ' lobby')),
  );
}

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
    btn.replaceChildren(icon('wrench'), `Draft the ${car.car}`);
  }
  $(`.car-card[data-i="${i}"]`)?.focus({ preventScroll: true });
}

function draftSelected() {
  if (state.selected < 0) return;
  state.phase = 'build';
  state.choices = stockChoices();
  savePlay();
  go('play');
}

// ---------- build ----------

let buildCtx = null;

function renderBuild(root) {
  const d = state.deal;
  const car = d.hand[state.selected];
  const limits = limitsOf(d);
  const cats = resolveOptions(car);

  const catEls = cats.map((cat) => h('fieldset', { class: 'cat' },
    h('legend', {}, h('b', { text: cat.label }), h('small', { text: cat.blurb })),
    h('div', { class: 'opts' }, cat.options.map((o) => {
      const input = h('input', { type: 'radio', name: `cat-${cat.id}`, value: o.id, 'data-cat': cat.id });
      input.checked = state.choices[cat.id] === o.id;
      input.addEventListener('change', () => choose(cat.id, o.id, input));
      return h('label', { class: 'opt', 'data-cat': cat.id, 'data-opt': o.id },
        input,
        h('span', { class: 'opt-face' },
          h('span', { class: 'opt-name', text: o.label }),
          o.id === 'stock' ? h('span', { class: 'opt-meta', text: 'Free · ±0 PI' }) : h('span', { class: 'opt-meta' },
            h('span', { class: o.pi > 0 ? 'pi-plus' : o.pi < 0 ? 'pi-minus' : '', text: `${signedPi(o.pi)} PI` }),
            h('span', { text: o.credits ? cr(o.credits) : 'Free' })),
          o.note ? h('span', { class: 'opt-note', text: o.note }) : null,
          h('span', { class: 'opt-warn', hidden: true })));
    }))));

  const rail = h('aside', { class: 'rail', 'aria-label': 'Build meters' },
    h('div', { class: 'panel rail-car' },
      h('span', { class: 'panel-kicker', text: d.mode === 'daily' ? `DAILY ${d.date}` : 'FREE DRAFT' }),
      h('div', { class: 'rail-name', text: car.car }),
      h('div', { class: 'rail-tags' }, h('span', { id: 'rail-class' }), dtTag(car), h('span', { class: 'tag', id: 'rail-dt' }))),
    h('div', { class: 'panel meter', id: 'meter-budget' },
      h('div', { class: 'meter-head' }, h('span', { text: 'BUDGET' }), h('strong', { id: 'budget-text' })),
      h('div', { class: 'bar', role: 'meter', id: 'budget-bar', 'aria-label': 'Credits spent', 'aria-valuemin': '0', 'aria-valuemax': String(d.budget) }, h('div', { class: 'bar-fill', id: 'budget-fill' })),
      h('div', { class: 'meter-foot' }, h('span', { id: 'budget-left' }), h('span', { id: 'budget-pct' }))),
    h('div', { class: 'panel meter', id: 'meter-pi' },
      h('div', { class: 'meter-head' }, h('span', { text: 'PI vs CAP' }), h('strong', { id: 'pi-text' })),
      h('div', { class: 'bar', role: 'meter', id: 'pi-bar', 'aria-label': 'Performance index', 'aria-valuemin': String(car.basePi), 'aria-valuemax': String(d.cap.pi) }, h('div', { class: 'bar-fill', id: 'pi-fill' })),
      h('div', { class: 'meter-foot' }, h('span', { id: 'pi-left' }), h('span', { id: 'pi-sweet' }))),
    h('div', { class: 'panel meter' },
      h('div', { class: 'meter-head' }, h('span', { text: 'BALANCE' }), h('strong', { id: 'rot-text' })),
      h('div', { class: 'balance', id: 'balance', role: 'img' }, h('div', { class: 'balance-track' }), h('div', { class: 'balance-zone', id: 'balance-zone' }), h('div', { class: 'balance-mark', id: 'balance-mark' })),
      h('div', { class: 'balance-ends' }, h('span', { text: '← PUSHES' }), h('span', { text: 'JS ZONE' }), h('span', { text: 'LOOSE →' })),
      h('div', { class: 'bite-row' }, h('span', {}, 'Front bite ', h('b', { id: 'bite-num' })), h('span', { class: 'pips', id: 'bite-pips' }, [1, 2, 3, 4, 5].map(() => h('i'))))),
    h('div', { class: 'js-badge', id: 'js-badge' }, h('span', { class: 'js-mark', text: 'JS' }), h('div', {}, h('strong', { id: 'js-title' }), h('span', { id: 'js-text' }))),
    h('div', { class: 'panel spec-grid', id: 'spec-grid' }),
    h('div', { class: 'rail-actions' },
      h('button', { type: 'button', class: 'action-btn big', id: 'lock-in', onclick: lockIn }, icon('bolt'), 'Lock in & predict'),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'ghost-btn', onclick: () => { state.phase = 'deal'; savePlay(); go('play'); } }, icon('back'), 'Back to the deal'),
        h('button', { type: 'button', class: 'ghost-btn', onclick: () => { state.choices = stockChoices(); savePlay(); renderBuild(root); toast('Back to stock.'); } }, icon('reset'), 'Reset'))));

  root.replaceChildren(
    stepper('build'),
    h('div', { class: 'page-head' },
      h('div', {},
        h('div', { class: 'eyebrow', text: `BUILD / ${d.cap.label} CAP / ${num(d.budget)} CR` }),
        h('h1', {}, 'Spend it ', h('span', { text: 'well.' })),
        h('p', {}, 'Stay inside the budget and the cap. PI under the cap is pace left on the table, but grip beats power on a climb. Hit the JS zone for the driver bonus. ', h('kbd', { text: 'Tab' }), ' between parts, ', h('kbd', { text: '←' }), h('kbd', { text: '→' }), ' to choose, ', h('kbd', { text: 'L' }), ' to lock in.'))),
    h('div', { class: 'build-grid' }, h('div', { class: 'cats' }, catEls), rail));

  buildCtx = { car, limits, cats, lastClass: null };
  refreshBuild();
}

function choose(catId, optId, input) {
  const { car, limits } = buildCtx;
  const check = checkChoice(car, state.choices, catId, optId, limits);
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
}

function refreshBuild() {
  const { car, limits, cats } = buildCtx;
  const b = computeBuild(car, state.choices, limits);
  const d = state.deal;

  // Budget meter
  const spentPct = Math.min(100, (b.credits / d.budget) * 100);
  $('#budget-text').replaceChildren(num(b.credits), h('em', { text: ` / ${num(d.budget)}` }));
  const bf = $('#budget-fill');
  bf.style.width = `${spentPct}%`;
  bf.classList.toggle('hot', spentPct >= 90);
  $('#budget-bar').setAttribute('aria-valuenow', String(b.credits));
  $('#budget-left').replaceChildren(h('b', { text: num(b.creditsLeft) }), ' CR left');
  $('#budget-pct').textContent = `${Math.round(spentPct)}% spent`;

  // PI meter: scale from just under the base PI to the cap.
  const lo = car.basePi - 20;
  const piPct = Math.max(0, Math.min(100, ((b.pi - lo) / (d.cap.pi - lo)) * 100));
  $('#pi-text').replaceChildren(String(b.pi), h('em', { text: ` / ${d.cap.pi}` }));
  const pf = $('#pi-fill');
  pf.style.width = `${piPct}%`;
  const sweet = b.piLeft <= 5;
  pf.classList.toggle('hot', sweet);
  $('#pi-bar').setAttribute('aria-valuenow', String(b.pi));
  $('#pi-left').replaceChildren(h('b', { text: String(b.piLeft) }), ' PI left under the cap');
  const sw = $('#pi-sweet');
  sw.className = sweet ? 'sweet' : '';
  sw.textContent = sweet ? (b.piLeft === 0 ? 'ON THE CAP' : 'SWEET SPOT') : '';

  // Class chip, with a pop when the class changes
  const chip = $('#rail-class');
  chip.replaceChildren(classChip(b.piClass, b.pi));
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
  $('#js-title').textContent = b.js ? 'JS SPEC ✓' : 'NOT JS SPEC (YET)';
  const needs = [];
  if (b.drivetrain === 'FWD') needs.push('rear-drive (no FWD)');
  if (b.bite < JS_SPEC.minBite) needs.push(`front bite ${JS_SPEC.minBite}+ (has ${b.bite})`);
  if (b.rotation < JS_SPEC.minRot) needs.push(`a looser rear (rotation ${b.rotation}, wants ${JS_SPEC.minRot}–${JS_SPEC.maxRot})`);
  if (b.rotation > JS_SPEC.maxRot) needs.push(`a calmer rear (rotation ${b.rotation}, wants ${JS_SPEC.minRot}–${JS_SPEC.maxRot})`);
  $('#js-text').textContent = b.js ? ' Front grip. Rear problems. Driver bonus unlocked.' : ` Needs ${needs.join(', ')}.`;

  // Specs
  $('#spec-grid').replaceChildren(
    ...[['POWER', `${num(b.hp)} hp`], ['WEIGHT', `${num(b.kg)} kg`], ['HP/T', String(b.pw)],
      ['TYRES', b.compound === 'semi' ? 'Semi' : b.compound[0].toUpperCase() + b.compound.slice(1)], ['AERO', { none: 'None', front: 'Splitter', rear: 'Wing', full: 'Full' }[b.aero]], ['WIDTHS', `${b.widths.front}/${b.widths.rear}`]]
      .map(([k, v]) => h('div', {}, h('span', { text: k }), h('b', { text: v, title: v }))));

  // Warn on options that would bust a limit from here.
  for (const cat of cats) {
    for (const o of cat.options) {
      const label = $(`.opt[data-cat="${cat.id}"][data-opt="${o.id}"]`);
      if (!label) continue;
      const warn = $('.opt-warn', label);
      const chk = state.choices[cat.id] === o.id ? { ok: true } : checkChoice(car, state.choices, cat.id, o.id, limits);
      label.classList.toggle('busts', !chk.ok);
      warn.hidden = chk.ok;
      warn.textContent = chk.ok ? '' : chk.limit === 'budget' ? `${num(chk.build.overBudget)} CR over` : `${chk.build.overPi} PI over`;
    }
  }
}

async function lockIn() {
  if (state.busy || !buildCtx) return;
  const d = state.deal;
  const car = d.hand[state.selected];
  state.busy = true;
  const btn = $('#lock-in');
  if (btn) btn.disabled = true;
  try {
    const { draft } = await api('/api/drafts', { method: 'POST', body: { mode: d.mode, seed: d.seed, date: d.date, car: car.car, choices: state.choices } });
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
  const head = h('div', { class: 'page-head' },
    h('div', {},
      h('div', { class: 'eyebrow', text: `${d.mode === 'daily' ? `DAILY ${d.date}` : 'FREE DRAFT'} / ${d.cap.label} CAP / ${num(d.budget)} CR` }),
      h('h1', {}, d.car.car, ' ', h('span', { text: `${d.build.piClass} ${d.build.pi}` }))),
    h('div', { class: 'head-actions' }, h('a', { class: 'ghost-btn', href: '#play' }, icon('cards'), 'Garage')));
  const body = h('div');
  root.replaceChildren(stepper(r.tab, d.id), head, body);
  if (r.tab === 'tune') return renderTune(body, d);
  if (r.tab === 'run') return renderRun(body, d);
  return renderPredict(body, d);
}

function renderPredict(root, d) {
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
    ['OVERALL', `#${pl.overall}`, ` of ${pl.overallOf}`],
    [`IN ${pl.cls}`, `#${pl.classPos}`, ` of ${pl.classOf}`],
    [pl.classPos === 1 ? 'CLASS LEAD BY' : 'TO CLASS BEST', pl.gapToClassMs === null ? '—' : `${pl.gapToClassMs < 0 ? '−' : '+'}${(Math.abs(pl.gapToClassMs) / 1000).toFixed(2)}`, 's'],
  ].map(([k, v, small], i) => {
    const c = h('div', { class: 'place-chip' }, h('span', { text: k }), h('strong', {}, v, h('small', { text: small })));
    c.style.setProperty('--i', i);
    return c;
  });

  const hero = h('section', { class: `reveal-hero${animate ? '' : ' instant'}` },
    h('div', { class: 'reveal-kicker', text: 'PREDICTED MATSUMI CLIMB' }),
    h('div', { class: 'reveal-car', text: `${d.car.car} · ${b.piClass} ${b.pi} · ${b.drivetrain}${b.js ? ' · JS Spec' : ''}` }),
    timeEl,
    h('div', { class: 'band-line' }, `± ${secs(p.bandMs)} `, h('small', { text: '(80% band from your real runs)' })),
    bandViz,
    h('div', { class: 'place-chips' }, chips),
    h('div', { class: 'reveal-actions' },
      h('button', { type: 'button', class: 'ghost-btn', onclick: () => go(`d/${d.id}/tune`) }, icon('wrench'), 'Starting tune'),
      h('button', { type: 'button', class: 'action-btn big', onclick: () => go(`d/${d.id}/run`) }, icon('flag'), d.result ? 'See the result' : 'Go set it for real'),
      h('button', { type: 'button', class: 'ghost-btn', onclick: () => copyShare(d) }, icon('copy'), 'Copy')));

  // Board slice
  const slice = h('table', { class: 'board-slice' }, h('tbody', {}, pl.neighbours.map((n) => h('tr', { class: n.you ? 'you' : '' },
    h('td', { text: `#${n.rank}` }),
    h('td', {}, n.you ? `YOU · ${d.car.car}` : n.car),
    h('td', {}, classChip(n.class, n.you ? b.pi : n.pi)),
    h('td', { class: 't', text: formatTime(n.ms) })))));

  // Breakdown
  const baseS = p.baseMs / 1000;
  const items = [h('li', {}, h('span', {}, `Base: PI curve at ${b.pi}`), h('span', { class: 'pct', text: '' }), h('span', { class: 'sec', text: formatTime(p.baseMs) }))];
  for (const a of p.adjustments) {
    const sec = baseS * a.pct / 100;
    items.push(h('li', {},
      h('span', { text: a.label }),
      h('span', { class: `pct ${a.pct < 0 ? 'faster' : 'slower'}`, text: `${a.pct > 0 ? '+' : '−'}${Math.abs(a.pct).toFixed(2)}%` }),
      h('span', { class: `sec ${a.pct < 0 ? 'faster' : 'slower'}`, text: `${sec > 0 ? '+' : '−'}${Math.abs(sec).toFixed(2)}s` }),
      h('small', { text: a.why })));
  }
  if (!p.adjustments.length) items.push(h('li', {}, h('span', { class: 'muted', text: 'No adjustments: a textbook build for its PI.' }), h('span'), h('span')));
  items.push(h('li', { class: 'total' }, h('span', { text: 'Predicted' }), h('span', { class: 'pct', text: `${p.adjPct > 0 ? '+' : p.adjPct < 0 ? '−' : ''}${Math.abs(p.adjPct).toFixed(2)}%` }), h('span', { class: 'sec', text: formatTime(p.ms) })));

  const buildPanel = h('section', { class: 'panel panel-pad' },
    h('div', { class: 'panel-title-row' }, h('div', {}, h('span', { class: 'panel-kicker', text: 'THE BUILD' }), h('h2', { text: `${num(b.credits)} of ${num(d.budget)} CR` }))),
    h('ul', { class: 'parts' }, b.parts.length ? b.parts.map((x) => h('li', {}, h('span', { text: `${x.categoryLabel}: ${x.label}` }), h('span', { text: `${signedPi(x.pi)} PI · ${cr(x.credits)}` }))) : h('li', {}, h('span', { text: 'Bone stock. Brave.' }), h('span'))),
    h('p', { class: 'build-line', text: `${num(b.hp)} hp · ${num(b.kg)} kg · ${b.pw} hp/t · rotation ${b.rotation > 0 ? '+' : ''}${b.rotation} · bite ${b.bite}${b.js ? ' · JS Spec' : ''}` }));
  root.replaceChildren(h('div', { class: 'reveal-grid' },
    h('div', { class: 'stack' }, hero, buildPanel),
    h('div', { class: `stack${animate ? ' reveal-late' : ''}` },
      h('section', { class: 'panel panel-pad' },
        h('div', { class: 'panel-title-row' }, h('div', {}, h('span', { class: 'panel-kicker', text: 'ON YOUR REAL BOARD' }), h('h2', { text: `Would slot in at #${pl.overall}` }))),
        slice),
      h('section', { class: 'panel panel-pad' },
        h('div', { class: 'panel-title-row' }, h('div', {}, h('span', { class: 'panel-kicker', text: 'HOW THE MODEL GOT THERE' }), h('h2', { text: 'Breakdown' })), h('a', { class: 'link-btn', href: '#model', text: 'About the model' })),
        h('ul', { class: 'breakdown' }, items)))));

  if (animate) rollTime(timeEl, p.ms);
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

/**
 * A link to another local app (e.g. Tune on http://127.0.0.1:4181). Opened over Tailscale, that
 * address means nothing on the phone, so it becomes the same port on this page's own host, over
 * https (which is how tailscale serve publishes each app).
 */
function localAppHref(href) {
  const LOCAL = ['127.0.0.1', 'localhost', '[::1]'];
  try {
    const u = new URL(href);
    if (LOCAL.includes(location.hostname) || !LOCAL.includes(u.hostname) || !u.port) return href;
    return `https://${location.hostname}:${u.port}${u.pathname}`;
  } catch {
    return href;
  }
}

async function renderTune(root, d) {
  root.replaceChildren(h('div', { class: 'loading' }, h('span', { class: 'spinner' }), 'Asking Tune for a starting setup…'));
  let data;
  try {
    data = await api(`/api/drafts/${d.id}/tune`);
  } catch (err) {
    data = { available: false, reason: err.message, tuneUrl: state.status?.tune.url };
  }
  const tuneUrl = localAppHref(data.tuneUrl ?? state.status?.tune.url ?? 'http://127.0.0.1:4181');
  const openTune = h('a', { class: 'ghost-btn', href: tuneUrl, target: '_blank', rel: 'noopener noreferrer' }, icon('out'), 'Open in Tune');
  const inputsText = tuneInputsLine(d, data.sheet?.input);
  const kids = [
    h('div', { class: 'page-head' },
      h('div', {},
        h('div', { class: 'eyebrow', text: 'STARTING TUNE / FROM JS SPEC // TUNE' }),
        h('h2', { text: 'Starting setup, JS Spec style' }),
        h('p', { text: 'Worked out by Tune\'s own maths for this exact build. Tune can\'t take prefilled values, so "Open in Tune" just opens it: type the car numbers below to save or tweak it there.' })),
      h('div', { class: 'head-actions' }, openTune,
        h('button', { type: 'button', class: 'action-btn', onclick: () => go(`d/${d.id}/run`) }, icon('flag'), d.result ? 'See the result' : 'Go set it for real'))),
    h('div', { class: 'tune-head' },
      h('div', { class: 'tune-inputs' }, h('strong', { text: 'Car numbers for Tune: ' }), inputsText),
      h('button', { type: 'button', class: 'ghost-btn', onclick: async () => toast((await copyText(sheetText(d, data.sheet, inputsText))) ? 'Setup copied.' : 'Couldn\'t copy.') }, icon('copy'), 'Copy setup')),
  ];
  if (!data.available) {
    kids.push(h('div', { class: 'notice' }, icon('wrench'), h('div', {}, h('strong', { text: data.reason || 'Tune not found; open JS SPEC // TUNE' }), ' ', h('a', { class: 'link-btn', href: tuneUrl, target: '_blank', rel: 'noopener noreferrer', text: 'Open JS SPEC // TUNE' }), ' and type the numbers above in by hand.')));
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

function renderRun(root, d) {
  if (!d.result) return renderRunForm(root, d);
  const r = d.result;
  const animate = state.justResult === d.id;
  state.justResult = null;
  const fresh = new Set(animate ? r.fresh ?? [] : []);
  const hero = h('section', { class: `result-hero ${r.beat ? 'win' : 'lose'}` },
    h('div', { class: 'stamp', text: r.beat ? 'BEAT IT' : r.grade === 'BULLSEYE' ? 'CALLED IT' : 'MISSED IT' }),
    h('div', { class: 'delta', text: formatDelta(r.deltaMs) }),
    h('div', { class: 'result-sub' }, 'Real ', h('b', { text: formatTime(r.realMs) }), ' vs predicted ', h('b', { text: formatTime(d.prediction.ms) }), ` ±${secs(d.prediction.bandMs)}`),
    h('div', { class: 'score-row' },
      h('div', {}, h('span', { text: 'GRADE' }), h('strong', { class: r.grade.length > 8 ? 'small' : '', text: r.grade })),
      h('div', {}, h('span', { text: 'ACCURACY' }), h('strong', { text: `${r.accuracy}%` })),
      h('div', {}, h('span', { text: 'POINTS' }), h('strong', { text: num(r.points) })),
      h('div', {}, h('span', { text: 'STREAK' }), h('strong', { text: r.streak ? `🔥 ${r.streak}` : '0' }))));

  const achs = (r.achievements ?? []).map((id) => ACHIEVEMENTS.find((a) => a.id === id)).filter(Boolean);
  const achEls = achs.map((a, i) => {
    const el = h('div', { class: 'ach' }, fresh.has(a.id) ? h('span', { class: 'ach-new', text: 'NEW' }) : null, h('span', { class: 'ach-icon', text: a.icon }), h('div', {}, h('strong', { text: a.title }), h('small', { text: a.how })));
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
      `Sends ${d.car.car}, ${d.build.piClass} ${d.build.pi}, ${formatTime(r.realMs)}, ${d.build.drivetrain}, status "JS Garage draft". Nothing is sent until you click.`,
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
        h('div', { class: 'panel-title-row' }, h('div', {}, h('span', { class: 'panel-kicker', text: 'TROPHIES THIS RUN' }), h('h2', { text: achs.length ? `${achs.length} earned` : 'None this time' })), h('a', { class: 'link-btn', href: '#trophies', text: 'All trophies' })),
        achs.length ? h('div', { class: 'ach-grid' }, achEls) : h('p', { text: 'Beat the prediction, nail it to the tenth, or build JS Spec to start collecting.' })),
      h('section', { class: 'panel panel-pad' },
        h('div', { class: 'panel-title-row' }, h('div', {}, h('span', { class: 'panel-kicker', text: 'ON YOUR REAL BOARD' }), h('h2', { text: `#${r.placement.overall} overall · #${r.placement.classPos} in ${r.placement.cls}` }))),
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
  const submit = async (e) => {
    e.preventDefault();
    const ms = parseTime(input.value);
    if (!ms) { shake(input); toast('That doesn\'t look like a time. Try 2:19.990.', true); input.focus(); return; }
    try {
      const out = await api(`/api/drafts/${d.id}/result`, { method: 'POST', body: { time: input.value } });
      state.justResult = d.id;
      await refreshDrafts();
      await refreshStatus();
      if (out.fresh?.length) toast(`Unlocked: ${out.fresh.map((id) => ACHIEVEMENTS.find((a) => a.id === id)?.title).join(', ')}`);
      render();
    } catch (err) {
      toast(err.message, true);
    }
  };
  root.replaceChildren(h('div', { class: 'run-grid' },
    h('section', { class: 'panel panel-pad' },
      h('span', { class: 'panel-kicker', text: 'GO SET IT FOR REAL' }),
      h('h2', { text: 'What did you run?' }),
      h('p', { text: `Build it in the game, run Matsumi Climb, and type your time. The prediction is ${formatTime(d.prediction.ms)} ±${secs(d.prediction.bandMs)}.` }),
      h('form', { class: 'time-form', onsubmit: submit },
        input,
        h('button', { type: 'submit', class: 'action-btn big' }, icon('flag'), 'Log it')),
      preview),
    h('section', { class: 'panel panel-pad' },
      h('span', { class: 'panel-kicker', text: 'THE TARGET' }),
      h('h2', { text: formatTime(d.prediction.ms) }),
      h('p', { text: `Beat it and the streak goes on. Inside ±${secs(d.prediction.bandMs)} counts as "in the band". Within 0.25 s and the model takes a bow.` }),
      h('ul', { class: 'parts' }, d.build.parts.map((x) => h('li', {}, h('span', { text: `${x.categoryLabel}: ${x.label}` }), h('span', { text: `${signedPi(x.pi)} PI` })))),
      h('div', { class: 'result-actions' },
        h('button', { type: 'button', class: 'ghost-btn', onclick: () => go(`d/${d.id}/tune`) }, icon('wrench'), 'Starting tune'),
        h('button', { type: 'button', class: 'danger-btn', onclick: () => abandon(d) }, icon('trash'), 'Bin this draft')))));
  setTimeout(() => input.focus({ preventScroll: true }), 50);
}

async function abandon(d) {
  if (!window.confirm(`Bin the ${d.car.car} draft? It won't count for anything.`)) return;
  try {
    await api(`/api/drafts/${d.id}`, { method: 'DELETE' });
    await refreshDrafts();
    await refreshStatus();
    go('play');
    toast('Draft binned.');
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

async function renderHistory(root) {
  await refreshDrafts();
  const head = h('div', { class: 'page-head' }, h('div', {},
    h('div', { class: 'eyebrow', text: 'RECORDS / EVERY DRAFT' }),
    h('h1', {}, 'The ', h('span', { text: 'logbook.' })),
    h('p', { text: 'Every draft you locked in, newest first. Click one to see the prediction, the tune and the result.' })));
  if (!state.drafts.length) {
    root.replaceChildren(head, h('div', { class: 'panel empty' }, h('strong', { text: 'No drafts yet.' }), 'Deal yourself in from the ', h('a', { class: 'link-btn', href: '#play', text: 'garage' }), '.'));
    return;
  }
  const rows = state.drafts.map((d) => {
    const r = d.result;
    const tr = h('tr', { class: 'row', tabindex: '0', onclick: () => go(`d/${d.id}/${r ? 'run' : 'predict'}`), onkeydown: (e) => { if (e.key === 'Enter') go(`d/${d.id}/${r ? 'run' : 'predict'}`); } },
      h('td', { class: 't', text: d.date }),
      h('td', {}, h('span', { class: d.mode === 'daily' ? 'tag hot' : 'tag', text: d.mode === 'daily' ? 'DAILY' : 'FREE' })),
      h('td', { class: 'car', text: d.car.car }),
      h('td', {}, classChip(d.cap.cls, d.cap.pi)),
      h('td', {}, classChip(d.build.piClass, d.build.pi)),
      h('td', { class: 't', text: `${formatTime(d.prediction.ms)} ±${secs(d.prediction.bandMs)}` }),
      h('td', { class: 't', text: r ? formatTime(r.realMs) : '—' }),
      h('td', {}, r ? h('span', { class: r.beat ? 'd-good' : 'd-bad', text: formatDelta(r.deltaMs) }) : h('span', { class: 'tag', text: 'NOT RUN' })),
      h('td', { class: 'icons', title: (r?.achievements ?? []).map((id) => ACHIEVEMENTS.find((a) => a.id === id)?.title).join(', ') }, (r?.achievements ?? []).map((id) => ACHIEVEMENTS.find((a) => a.id === id)?.icon ?? '').join('')));
    return tr;
  });
  root.replaceChildren(head, h('section', { class: 'panel panel-pad' }, h('div', { class: 'table-wrap' }, h('table', { class: 'history' },
    h('thead', {}, h('tr', {}, ['DATE', 'MODE', 'CAR', 'CAP', 'BUILD', 'PREDICTED', 'REAL', 'Δ', 'TROPHIES'].map((t) => h('th', { scope: 'col', text: t })))),
    h('tbody', {}, rows)))));
}

// ---------- trophies ----------

async function renderTrophies(root) {
  await refreshStatus();
  const un = state.unlocked ?? {};
  const got = ACHIEVEMENTS.filter((a) => un[a.id]).length;
  root.replaceChildren(
    h('div', { class: 'page-head' }, h('div', {},
      h('div', { class: 'eyebrow', text: `RECORDS / ${got} OF ${ACHIEVEMENTS.length}` }),
      h('h1', {}, 'Trophy ', h('span', { text: 'cabinet.' })),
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
  const metric = (k, v, note) => h('div', { class: 'metric' }, h('span', { text: k }), h('strong', { text: v }), note ? h('small', { text: note }) : null);

  root.replaceChildren(
    h('div', { class: 'page-head' }, h('div', {},
      h('div', { class: 'eyebrow', text: `REFERENCE / ${model.n} REAL RUNS` }),
      h('h1', {}, 'About the ', h('span', { text: 'model.' })),
      h('p', { text: 'How a build becomes a Matsumi time, and how wrong it is on your real runs. No black boxes: everything here is in lib/model.mjs.' }))),
    h('div', { class: 'model-grid' },
      h('div', { class: 'stack' }, h('section', { class: 'panel panel-pad' },
        h('div', { class: 'panel-title-row' }, h('div', {}, h('span', { class: 'panel-kicker', text: 'TIME vs PI' }), h('h2', { text: 'Your board and the fitted curve' }))),
        h('div', { class: 'legend' }, h('span', {}, h('i'), 'Real runs'), h('span', {}, h('i', { class: 'line' }), 'Fitted curve (median isotonic)'), h('span', {}, h('i', { class: 'area' }), '±80% band')),
        modelChart(model, curve),
        h('details', { class: 'table-view' }, h('summary', { text: 'Show the runs as a table' }),
          h('div', { class: 'table-wrap' }, h('table', { class: 'adj-table' },
            h('thead', {}, h('tr', {}, ['CAR', 'PI', 'TIME', 'OFF BY (LOO)'].map((t) => h('th', { text: t })))),
            h('tbody', {}, model.points.slice().sort((a, b) => a.t - b.t).map((p) => h('tr', {},
              h('td', { text: p.car }), h('td', { class: 'mono', text: String(p.pi) }), h('td', { class: 'mono', text: formatTime(p.t * 1000) }), h('td', { class: 'mono', text: `${p.res > 0 ? '+' : '−'}${Math.abs(p.res).toFixed(2)}s` })))))))),
      h('section', { class: 'panel panel-pad prose' },
        h('span', { class: 'panel-kicker', text: 'HOW IT WORKS' }),
        h('p', {}, h('strong', { text: '1. The curve. ' }), 'Time against PI on every run on your board, fitted with median isotonic regression: pool-adjacent-violators, pooling by median. It can only go down as PI goes up, and one slow sleeper build can\'t drag it around. Straight lines join the fitted blocks.'),
        h('p', {}, h('strong', { text: '2. The adjustments. ' }), 'Percentage nudges for drivetrain, power-to-weight balance, tyres, aero and handling balance, listed below. Your board has no drivetrain or power data, so these are documented priors, not fitted.'),
        h('p', {}, h('strong', { text: '3. The band. ' }), 'The 80th percentile of how far off the curve was on the 20 runs nearest in PI (leave-one-out), never under 0.75 s, plus half of whatever the adjustments moved the time. Sparse classes get wider bands.'),
        h('p', {}, 'Honest note: a straight line has a similar mean miss (it wins on a couple of big outliers), but the isotonic curve has the smaller typical miss and follows the board where it bends, like the jump from R to X.'))),
      h('div', { class: 'stack' },
        h('section', { class: 'panel panel-pad' },
          h('div', { class: 'panel-title-row' }, h('div', {}, h('span', { class: 'panel-kicker', text: 'ERROR ON YOUR REAL RUNS' }), h('h2', { text: 'How wrong is it?' }))),
          h('div', { class: 'metric-grid' },
            metric('TYPICAL MISS', `±${m.looMedianAe.toFixed(2)}s`, 'Median, leave-one-out: each run predicted without itself'),
            metric('MEAN MISS', `±${m.looMae.toFixed(2)}s`, `${m.looMaePct.toFixed(1)}% of the run time, leave-one-out`),
            metric('80% OF RUNS', `≤ ${m.looP80.toFixed(2)}s`, 'Leave-one-out'),
            metric('BAND COVERAGE', `${Math.round(m.bandCoverage * 100)}%`, 'Runs inside their own ± band (target 80%)'),
            metric('IN-SAMPLE', `±${m.inSampleMae.toFixed(2)}s`, 'Mean miss on the data it was fitted on (flatters it)'),
            metric('STRAIGHT LINE', `±${m.linearLooMae.toFixed(2)}s`, 'A least-squares line, leave-one-out, for comparison'),
            metric('IGNORING PI', `±${m.flatLooMae.toFixed(2)}s`, 'Just guessing the median time'),
            metric('BIAS', `${m.looBias > 0 ? '+' : ''}${m.looBias.toFixed(2)}s`, 'Median signed miss: + means runs were slower than called'))))),
    h('section', { class: 'panel panel-pad' },
      h('span', { class: 'panel-kicker', text: 'THE ADJUSTMENTS' }),
      h('div', { class: 'table-wrap' }, h('table', { class: 'adj-table' },
        h('thead', {}, h('tr', {}, ['WHAT', 'EFFECT ON TIME', 'WHY'].map((t) => h('th', { text: t })))),
        h('tbody', {}, [
          ['AWD', '−0.8% (A and below) · −0.6% S1 · −0.3% S2 · 0 R/X', 'Traction out of hairpins on a climb'],
          ['FWD', '+0.6% to +1.8% with power', 'The fronts steer and drive'],
          ['Power-to-weight', '+12 × ln(ratio ÷ 1.05)², max +2%', 'Ratio = hp/t ÷ the typical 35·e^(PI/320). Too much bogs grip, too little bogs uphill'],
          ['Tyres', 'Street +1.5% · Sport +0.6% · Semi 0 · Slick −0.5% · Rally +2%', 'Grip beyond what PI counts. Your board is mostly semis'],
          ['Aero', 'None: 0 to +1.0% by class · Full: +0.1% low class to −0.8% at X', 'Downforce pays from S2 up'],
          ['Balance', 'Rotation 5+: +0.8% · −2 or less: +0.5%', 'Spinning or washing wide'],
          ['JS Spec', '−0.4%', 'Front grip, rear problems: the build you drive best'],
          ['Cap', 'Total held to ±6%', 'So the curve stays the boss'],
        ].map((row) => h('tr', {}, row.map((c, i) => h('td', { class: i === 1 ? 'mono' : '', text: c })))))))),
  );
}

function modelChart(model, curve) {
  const W = 760;
  const H = 420;
  const M = { l: 58, r: 16, t: 12, b: 42 };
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
  for (let t = yMin; t <= yMax; t += ystep) {
    grid.append(s('line', { x1: M.l, x2: W - M.r, y1: Y(t), y2: Y(t) }));
    axis.append(s('text', { x: M.l - 8, y: Y(t) + 4, 'text-anchor': 'end' }, formatTime(t * 1000).replace(/\.000$/, '')));
  }
  for (let pi = Math.ceil(x0 / 100) * 100; pi <= x1; pi += 100) {
    axis.append(s('text', { x: X(Math.min(pi, 999)), y: H - M.b + 18, 'text-anchor': 'middle' }, String(Math.min(pi, 999))));
  }
  axis.append(s('text', { class: 'axis-title', x: (M.l + W - M.r) / 2, y: H - 6, 'text-anchor': 'middle' }, 'PI'));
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

// ---------- settings ----------

async function renderSettings(root) {
  await refreshStatus();
  const st = state.status;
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
      h('div', { class: 'eyebrow', text: 'REFERENCE / SETTINGS' }),
      h('h1', {}, 'Garage ', h('span', { text: 'settings.' })))),
    h('div', { class: 'stack' },
      h('section', { class: 'panel panel-pad' },
        h('div', { class: 'switch-row' },
          h('div', {}, h('label', { for: 'set-matsumi' }, h('strong', { text: 'Matsumi logging' })),
            h('p', { id: 'set-matsumi-help', text: 'Off by default. When it\'s on, each finished draft gets an "Also log this run to Matsumi" button. Nothing is ever sent unless you click that button for that run. Matsumi has to be running.' })),
          h('span', { class: 'switch' }, toggle, h('i')))),
      h('section', { class: 'panel panel-pad' },
        h('span', { class: 'panel-kicker', text: 'CONNECTIONS' }),
        h('dl', { class: 'kv' },
          h('dt', { text: 'Matsumi board' }), h('dd', { text: st.board.available ? `${st.board.runs} runs, ${st.board.cars} cars, from ${st.board.source === 'api' ? st.matsumiUrl : 'its runs file (Matsumi not running)'}` : st.board.reason }),
          h('dt', { text: 'Matsumi URL' }), h('dd', { text: st.matsumiUrl }),
          h('dt', { text: 'Tune maths' }), h('dd', { text: st.tune.available ? 'Loaded from JS SPEC // TUNE' : st.tune.reason }),
          h('dt', { text: 'Tune URL' }), h('dd', { text: st.tune.url })),
        h('div', { class: 'result-actions' }, h('button', { type: 'button', class: 'ghost-btn', onclick: async () => { state.status = await api('/api/status?fresh=1'); updateChrome(); render(); toast('Board re-read.'); } }, icon('reset'), 'Re-read the board'))),
      h('section', { class: 'panel panel-pad' },
        h('span', { class: 'panel-kicker', text: 'KEYBOARD' }),
        h('div', { class: 'keys-list' },
          h('kbd', { text: 'D' }), h('span', { text: 'Daily draft (from the garage)' }),
          h('kbd', { text: 'F' }), h('span', { text: 'Free draft / re-deal' }),
          h('kbd', { text: '1–5' }), h('span', { text: 'Pick a card from your hand' }),
          h('kbd', { text: 'Enter' }), h('span', { text: 'Draft the picked car' }),
          h('kbd', { text: 'L' }), h('span', { text: 'Lock in the build and predict' }),
          h('kbd', { text: 'Esc' }), h('span', { text: 'Back a step' }),
          h('kbd', { text: 'Tab ←→' }), h('span', { text: 'Move between parts and choose options' }))),
      h('p', { class: 'muted', text: 'Animations follow your system\'s "reduce motion" setting.' })));
}

// ---------- keyboard ----------

document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const tag = e.target?.tagName;
  const typing = tag === 'INPUT' && !['radio', 'checkbox'].includes(e.target.type) || tag === 'TEXTAREA' || tag === 'SELECT';
  if (typing) return;
  const r = route();
  if (r.view !== 'play') return;
  const k = e.key;
  if (state.phase === 'lobby') {
    if (k === 'd' || k === 'D') { e.preventDefault(); startDeal('daily'); }
    if (k === 'f' || k === 'F') { e.preventDefault(); startDeal('free'); }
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
  loadPlay();
  try {
    await refreshDrafts();
  } catch (err) {
    toast(err.message, true);
  }
  render();
})();

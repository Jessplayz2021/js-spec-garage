// Finding Matsumi: the port it saved (an untrusted file), checked against its GET /api/health,
// then 4174. A fake fetch and temp port files only: never the real Matsumi, never the network.
import './fixtures/no-real-apps.mjs'; // never a real app or the internet
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  matsumiPortFile, parseSavedPort, readSavedPort, isMatsumiAt, findMatsumi, matsumiLocator,
  logRun, DEFAULT_MATSUMI_URL, MATSUMI_APP_ID, MATSUMI_START_HINT,
} from '../lib/matsumi.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** A fake fetch: `answers` maps a URL to { status, body } (or an Error to throw). Records every call. */
function fakeFetch(answers = {}) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const a = answers[String(url)];
    if (!a) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    if (a instanceof Error) throw a;
    const status = a.status ?? 200;
    return {
      status,
      ok: status >= 200 && status < 300,
      json: async () => (typeof a.body === 'string' ? JSON.parse(a.body) : a.body),
    };
  };
  fn.calls = calls;
  return fn;
}

const HEALTHY = { ok: true, app: MATSUMI_APP_ID };

async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'garage-port-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

async function portFileWith(t, text) {
  const file = path.join(await tempDir(t), 'port');
  await fs.writeFile(file, text);
  return file;
}

test('the port file is where Matsumi saves it: LOCALAPPDATA, else APPDATA, else ~/.config', () => {
  const home = path.join(os.tmpdir(), 'home');
  assert.equal(matsumiPortFile({ LOCALAPPDATA: 'L', APPDATA: 'R' }, home), path.join('L', 'JS Spec Matsumi', 'port'));
  assert.equal(matsumiPortFile({ APPDATA: 'R' }, home), path.join('R', 'JS Spec Matsumi', 'port'));
  assert.equal(matsumiPortFile({ LOCALAPPDATA: '', APPDATA: 'R' }, home), path.join('R', 'JS Spec Matsumi', 'port'), 'an empty LOCALAPPDATA is unset, as in Matsumi');
  assert.equal(matsumiPortFile({}, home), path.join(home, '.config', 'JS Spec Matsumi', 'port'));
});

test('a saved port is only a plain whole number from 1024 to 65535', () => {
  for (const [text, port] of [['51234', 51234], ['51234\r\n', 51234], [' 4174 ', 4174], ['1024', 1024], ['65535', 65535]]) {
    assert.equal(parseSavedPort(text), port, JSON.stringify(text));
  }
  for (const bad of ['', '   ', 'abc', '4174abc', 'abc4174', '0x1F90', '1e4', '+4174', '-4174', '4174.0', '04174', '41 74',
    '127.0.0.1:51234', 'evil.example:51234', 'http://evil.example:51234', '51234\n4174', '123456']) {
    assert.equal(parseSavedPort(bad), null, `garbage ${JSON.stringify(bad)} is refused`);
  }
  for (const out of ['0', '80', '443', '1023', '65536', '99999']) {
    assert.equal(parseSavedPort(out), null, `out of range ${out} is refused`);
  }
  for (const notText of [51234, null, undefined, {}, ['51234']]) assert.equal(parseSavedPort(notText), null);
});

test('a valid saved port is used once the app there says it is Matsumi', async (t) => {
  const portFile = await portFileWith(t, '51234\r\n');
  const fetchImpl = fakeFetch({ 'http://127.0.0.1:51234/api/health': { body: HEALTHY } });
  assert.deepEqual(await findMatsumi({ portFile, fetchImpl }), { url: 'http://127.0.0.1:51234', from: 'port file' });
  assert.equal(fetchImpl.calls.length, 1, 'one health check, nothing else');
  assert.equal(fetchImpl.calls[0].url, 'http://127.0.0.1:51234/api/health');
  assert.equal(fetchImpl.calls[0].init.redirect, 'manual', 'a redirect is never followed');
  assert.equal(fetchImpl.calls[0].init.method, undefined, 'a plain GET');
});

test('garbage in the port file is ignored: 4174, and no request made from it', async (t) => {
  for (const text of ['not a port', 'evil.example:51234', 'http://evil.example:51234', '127.0.0.1:51234', '51234abc', '0x1F90', '']) {
    const portFile = await portFileWith(t, text);
    const fetchImpl = fakeFetch({ 'http://127.0.0.1:51234/api/health': { body: HEALTHY } });
    assert.deepEqual(await findMatsumi({ portFile, fetchImpl }), { url: DEFAULT_MATSUMI_URL, from: 'default' }, JSON.stringify(text));
    assert.equal(fetchImpl.calls.length, 0, `nothing fetched for ${JSON.stringify(text)}`);
  }
  // A file far bigger than a port number is not read at all.
  const big = await portFileWith(t, `51234${' '.repeat(200)}`);
  assert.equal(await readSavedPort(big), null);
});

test('a port out of range is refused: 4174, and no request made from it', async (t) => {
  for (const text of ['0', '80', '1023', '65536', '70000']) {
    const portFile = await portFileWith(t, text);
    const fetchImpl = fakeFetch({ [`http://127.0.0.1:${text}/api/health`]: { body: HEALTHY } });
    assert.deepEqual(await findMatsumi({ portFile, fetchImpl }), { url: DEFAULT_MATSUMI_URL, from: 'default' }, text);
    assert.equal(fetchImpl.calls.length, 0, `nothing fetched for ${text}`);
  }
});

test('no port file (or a folder in its place): falls back to 4174', async (t) => {
  const dir = await tempDir(t);
  const fetchImpl = fakeFetch();
  assert.deepEqual(await findMatsumi({ portFile: path.join(dir, 'port'), fetchImpl }), { url: DEFAULT_MATSUMI_URL, from: 'default' });
  assert.deepEqual(await findMatsumi({ portFile: dir, fetchImpl }), { url: DEFAULT_MATSUMI_URL, from: 'default' });
  assert.deepEqual(await findMatsumi({ portFile: null, fetchImpl }), { url: DEFAULT_MATSUMI_URL, from: 'default' });
  assert.equal(fetchImpl.calls.length, 0);
  assert.equal(DEFAULT_MATSUMI_URL, 'http://127.0.0.1:4174');
  assert.equal(await readSavedPort(path.join(dir, 'port')), null);
  assert.deepEqual(await fs.readdir(dir), [], 'nothing is created');
});

test('the app on the saved port is not Matsumi: it is not trusted, 4174 is used', async (t) => {
  const portFile = await portFileWith(t, '51234');
  const health = 'http://127.0.0.1:51234/api/health';
  const notMatsumi = [
    { body: { ok: true, app: 'js-spec-hub' } }, // another JS Spec app
    { body: { ok: true } }, // no app id
    { body: { ok: true, app: 'JS-SPEC-MATSUMI' } }, // not exactly the id
    { body: ['js-spec-matsumi'] },
    { body: null },
    { body: 'not json at all' },
    { status: 404, body: { error: 'No such API route.' } },
    { status: 302, body: HEALTHY }, // a redirect, even one claiming to be Matsumi
    { status: 500, body: HEALTHY },
    Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }), // a stale file: nothing there
  ];
  for (const answer of notMatsumi) {
    const fetchImpl = fakeFetch({ [health]: answer });
    assert.equal(await isMatsumiAt('http://127.0.0.1:51234', { fetchImpl }), false, JSON.stringify(answer.body ?? answer.message));
    assert.deepEqual(await findMatsumi({ portFile, fetchImpl }), { url: DEFAULT_MATSUMI_URL, from: 'default' });
  }
  assert.equal(await isMatsumiAt('http://127.0.0.1:51234', { fetchImpl: fakeFetch({ [health]: { body: HEALTHY } }) }), true);
});

test('a health check that never answers gives up and falls back', async (t) => {
  const portFile = await portFileWith(t, '51234');
  const hang = async (url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  });
  assert.deepEqual(await findMatsumi({ portFile, fetchImpl: hang, timeoutMs: 20 }), { url: DEFAULT_MATSUMI_URL, from: 'default' });
});

test('a URL you set always wins; without one, the locator looks again each time', async (t) => {
  const portFile = await portFileWith(t, '51234');
  const fetchImpl = fakeFetch({ 'http://127.0.0.1:51234/api/health': { body: HEALTHY }, 'http://127.0.0.1:52000/api/health': { body: HEALTHY } });

  const set = matsumiLocator({ configured: 'http://127.0.0.1:4174', portFile, fetchImpl });
  assert.equal(await set(), 'http://127.0.0.1:4174');
  assert.equal(fetchImpl.calls.length, 0, 'a set URL is used as it is, with no lookup');

  const found = matsumiLocator({ portFile, fetchImpl });
  assert.equal(await found(), 'http://127.0.0.1:51234');
  await fs.writeFile(portFile, '52000'); // Matsumi restarted on another port
  assert.equal(await found(), 'http://127.0.0.1:52000', 'no Garage restart needed');
  await fs.rm(portFile); // Matsumi closed cleanly and removed its port file
  assert.equal(await found(), DEFAULT_MATSUMI_URL);
});

test('wording: Matsumi is started from the JS Spec hub, not START-MATSUMI.bat', async () => {
  assert.equal(MATSUMI_START_HINT, 'Start it from the JS Spec hub');
  const draft = {
    car: { car: 'Test Car' }, mode: 'free', game: 'stock', budget: 100_000,
    build: { parts: [], pi: 800, piClass: 'S1', drivetrain: 'RWD', credits: 50_000, js: false },
    prediction: { ms: 140_000, bandMs: 2_000 },
    result: { realMs: 141_000, date: '2026-12-06' },
  };
  // Port 9 (discard) on this PC: nothing listens there, so this is refused locally.
  await assert.rejects(logRun(draft, { url: 'http://127.0.0.1:9', timeoutMs: 2000 }), (err) => {
    assert.equal(err.message, 'Matsumi isn\'t running at http://127.0.0.1:9. Start it from the JS Spec hub, then try again.');
    assert.equal(err.status, 502);
    return true;
  });
  for (const file of ['lib/matsumi.mjs', 'public/app.js', 'server.mjs', 'README.md']) {
    assert.doesNotMatch(await fs.readFile(path.join(ROOT, file), 'utf8'), /START-MATSUMI/, `${file} no longer mentions START-MATSUMI.bat`);
  }
  assert.match(await fs.readFile(path.join(ROOT, 'public', 'app.js'), 'utf8'), /Start JS SPEC \/\/ MATSUMI from the JS Spec hub, then reload\./);
});

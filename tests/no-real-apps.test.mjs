// The safety net for the whole suite: no test reaches a real JS Spec app (ports 4173-4204, such as
// Matsumi on 4174) or the internet. See tests/fixtures/no-real-apps.mjs. Nothing here connects to a
// real app port: the guard's own check uses a local fake on a random port, refused on purpose.
import { DEAD_URL, REAL_APP_PORTS, refusedTarget, refusedConnections, alsoRefuse, stopRefusing } from './fixtures/no-real-apps.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createBoard } from '../server.mjs';
import { Store } from '../lib/store.mjs';
import { testServer } from './fixtures/test-server.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const testFiles = async () => (await fs.readdir(HERE)).filter((f) => f.endsWith('.test.mjs')).sort();
const read = (f) => fs.readFile(path.join(HERE, f), 'utf8');

test('the guard refuses every JS Spec app port and anything off this PC', () => {
  assert.deepEqual(REAL_APP_PORTS, { min: 4173, max: 4204 });
  for (const port of [4173, 4174, 4180, 4181, 4185, 4204, '4174']) {
    for (const host of ['127.0.0.1', 'localhost', '::1', undefined]) {
      assert.equal(refusedTarget({ host, port }), 'a real JS Spec app port', `${host}:${port}`);
    }
  }
  assert.equal(refusedTarget({ host: 'example.com', port: 443 }), 'not this PC');
  assert.equal(refusedTarget({ host: '192.168.1.20', port: 51234 }), 'not this PC');
  for (const port of [9, 4172, 4205, 51234]) assert.equal(refusedTarget({ host: '127.0.0.1', port }), null, `${port} is allowed`);
  assert.equal(DEAD_URL, 'http://127.0.0.1:9');
});

test('a refused connection never reaches the app, and is recorded', async (t) => {
  let hits = 0;
  const fake = http.createServer((rq, rs) => { hits += 1; rs.end('{"ok":true,"app":"js-spec-matsumi"}'); });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const { port } = fake.address();
  t.after(() => new Promise((r) => fake.close(r)));
  alsoRefuse(port); // stands in for a real app's port
  const before = refusedConnections.length;
  try {
    const viaFetch = await fetch(`http://127.0.0.1:${port}/api/health`).then(() => null, (err) => err.cause?.code ?? err.code);
    const viaHttp = await new Promise((resolve) => {
      http.get({ host: '127.0.0.1', port, path: '/api/health' }, () => resolve(null)).on('error', (err) => resolve(err.code));
    });
    assert.equal(viaFetch, 'ENOREALAPPS');
    assert.equal(viaHttp, 'ENOREALAPPS');
    assert.equal(hits, 0, 'not one request got through');
    assert.deepEqual(refusedConnections.slice(before), [`127.0.0.1:${port} (refused for this test)`, `127.0.0.1:${port} (refused for this test)`]);
  } finally {
    refusedConnections.splice(before); // expected here; anywhere else it fails the file
    stopRefusing(port);
  }
  // Once allowed again, the same fake answers: the guard only refuses what it should.
  assert.equal((await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()).app, 'js-spec-matsumi');
  assert.equal(hits, 1);
});

test('every test file loads the guard', async () => {
  const files = await testFiles();
  assert.ok(files.length >= 17);
  for (const f of files) {
    assert.match(await read(f), /^import (\{[^}]*\} from )?'\.\/fixtures\/no-real-apps\.mjs';/m, `${f} imports ./fixtures/no-real-apps.mjs`);
  }
});

test('no test builds a server or calls Matsumi without saying where Matsumi is', async () => {
  for (const f of await testFiles()) {
    const src = await read(f);
    // Servers come from testServer (Matsumi defaults to the dead URL), never createServer itself.
    assert.doesNotMatch(src, /import\s*\{[^}]*\bcreateServer\b[^}]*\}\s*from\s*'\.\.\/server\.mjs'/, `${f} imports createServer`);
    assert.doesNotMatch(src, /(^|[^.\w])createServer\(/m, `${f} calls createServer directly`);
    // loadBoard and logRun default to 4174, so each call names its URL.
    assert.doesNotMatch(src, /\bloadBoard\(\s*\)/, `${f} calls loadBoard with no options, so no URL`);
    for (const [call] of src.matchAll(/\bloadBoard\(\{[^}]*\}/g)) assert.match(call, /\burl:/, `${f}: ${call}`);
    for (const [call] of src.matchAll(/\blogRun\([^\n]*/g)) assert.match(call, /\burl:/, `${f}: ${call}`);
    // The port lookup defaults to the real port file and the real fetch, so each call passes a fake fetch.
    for (const [call] of src.matchAll(/\b(?:findMatsumi|matsumiLocator|isMatsumiAt)\([^\n]*/g)) assert.match(call, /\bfetchImpl\b/, `${f}: ${call}`);
  }
});

test('testServer points Matsumi at the dead URL when a test leaves it out', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'garage-safe-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const board = createBoard(async () => ({ available: false, source: null, runs: [], reason: 'No board.' }));
  for (const opts of [{}, { matsumiUrl: undefined }]) {
    const srv = testServer({ store: await new Store(path.join(dir, 'g.json')).load(), board, ...opts });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const st = await (await fetch(`http://127.0.0.1:${srv.address().port}/api/status`)).json();
      assert.equal(st.matsumiUrl, DEAD_URL);
    } finally {
      await new Promise((r) => srv.close(r));
    }
  }
});

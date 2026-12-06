// Tailnet front-door hardening brought over from IDM PR #117 (js-spec-idm issue #97): request
// targets that aren't a plain "/path" never reach a page, and more proxy headers count as "came
// through a proxy" (lib/remote.mjs, the same file as IDM's).

import { DEAD_URL } from './fixtures/no-real-apps.mjs'; // never a real app or the internet
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { viaProxy, remoteGate } from '../lib/remote.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBoard } from '../server.mjs';
import { testServer } from './fixtures/test-server.mjs';
import { Store } from '../lib/store.mjs';
import { loadBoard } from '../lib/matsumi.mjs';
import { loadTuneLib } from '../lib/tunebridge.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

async function start(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'garage-117-'));
  const store = await new Store(path.join(dir, 'garage.json')).load();
  const board = createBoard(() => loadBoard({ url: DEAD_URL, file: path.join(HERE, 'fixtures', 'runs.json') }), { ttlMs: 0 });
  const server = testServer({ store, board, tune: () => loadTuneLib(path.join(HERE, 'fixtures', 'fake-tune.mjs')), matsumiUrl: 'http://127.0.0.1:9', tuneUrl: 'http://127.0.0.1:9', today: () => '2026-12-05' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(async () => { server.close(); await fs.rm(dir, { recursive: true, force: true }); });
  return server.address().port;
}

/** A raw request with exactly these headers (Host included) and this request target. */
function raw(port, { method = 'GET', path: p = '/', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers, setHost: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* text */ }
        resolve({ status: res.statusCode, json, text });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

test('IDM #117: an absolute-form request target gets a 421, whatever the Host says', async (t) => {
  const port = await start(t);
  const host = `127.0.0.1:${port}`;
  assert.equal((await raw(port, { path: '/health', headers: { Host: host } })).status, 200, 'the normal form still works');
  for (const target of ['http://evil.example/health', `http://${host}/health`, 'http://evil.example/api/x', 'https://evil.example/']) {
    assert.equal((await raw(port, { path: target, headers: { Host: host } })).status, 421, target);
  }
  assert.equal((await raw(port, { method: 'OPTIONS', path: '*', headers: { Host: host } })).status, 421, 'the asterisk form too');
  assert.equal((await raw(port, { method: 'POST', path: `http://${host}/api/x`, headers: { Host: host, 'Content-Type': 'application/json', Origin: `http://${host}` } })).status, 421, 'a write too');
});

test('IDM #117: a request target starting "//" (or "/\\") gets a 421 too', async (t) => {
  const port = await start(t);
  const host = `127.0.0.1:${port}`;
  for (const target of ['//evil.example/health', '//evil.example/api/x', `//${host}/health`, '//', '/\\evil.example/health', '/\\/evil.example/api/x']) {
    const r = await raw(port, { path: target, headers: { Host: host } });
    assert.equal(r.status, 421, target);
    assert.deepEqual(r.json, { error: 'Unknown host.' }, target);
  }
  // Ordinary paths and a query are untouched.
  assert.equal((await raw(port, { path: '/health', headers: { Host: host } })).status, 200);
  assert.equal((await raw(port, { path: '/health?x=1', headers: { Host: host } })).status, 200);
});

const NEW_PROXY_HEADERS = ['X-Client-IP', 'True-Client-IP', 'X-Original-Host', 'CF-Connecting-IP', 'X-Forwarded-Server', 'X-ProxyUser-Ip',
  'Forwarded-For', 'X-Cluster-Client-IP', 'Fastly-Client-IP', 'X-Original-Forwarded-For', 'X-Host', 'Client-IP'];

test('IDM #117: more proxy headers count as "came through a proxy", dashed or underscored, in any case', async (t) => {
  for (const name of NEW_PROXY_HEADERS) {
    for (const spelling of [name, name.toLowerCase(), name.toUpperCase(), name.replace(/-/g, '_'), name.toLowerCase().replace(/-/g, '_')]) {
      assert.equal(viaProxy({ host: '127.0.0.1:4188', [spelling]: '1.2.3.4' }), true, spelling);
      assert.deepEqual(remoteGate({ loopbackOk: true, headers: { [spelling.toLowerCase()]: '1.2.3.4' }, port: 4188 }), { ok: false, status: 421 }, spelling);
    }
  }
  for (const name of ['x-client', 'x-client-ip-note', 'client-ip-note', 'x-original-hostname', 'cf-ray', 'x-proxyuser', 'content-type', 'x-hostname', 'x-host-note', 'forwarded-for-note', 'x-cluster-client', 'fastly-debug', 'x-original-url', 'x-client-data']) {
    assert.equal(viaProxy({ [name]: '1' }), false, `${name} is not a proxy header`);
  }
  const port = await start(t);
  const host = `127.0.0.1:${port}`;
  for (const name of [...NEW_PROXY_HEADERS, 'X_Client_IP', 'True_Client_IP', 'CF_Connecting_IP', 'X_ProxyUser_Ip', 'Forwarded_For', 'X_Cluster_Client_IP', 'Fastly_Client_IP', 'X_Original_Forwarded_For', 'X_Host', 'Client_IP']) {
    assert.equal((await raw(port, { path: '/health', headers: { Host: host, [name]: '203.0.113.9' } })).status, 421, name);
  }
  assert.equal((await raw(port, { path: '/health', headers: { Host: host } })).status, 200);
  // An ordinary browser's headers on this PC are still fine.
  const browser = { 'User-Agent': 'Mozilla/5.0', Accept: '*/*', 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Ch-Ua': '"x"', Priority: 'u=1', DNT: '1', 'Sec-GPC': '1', 'Cache-Control': 'no-cache', Pragma: 'no-cache', 'X-Requested-With': 'XMLHttpRequest', 'X-Client-Data': 'abc' };
  assert.equal((await raw(port, { path: '/health', headers: { Host: host, ...browser } })).status, 200);
});

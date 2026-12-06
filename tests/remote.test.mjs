// lib/remote.mjs is shared by every JS Spec app; this file is copied alongside it.
import './fixtures/no-real-apps.mjs'; // never a real app or the internet
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { loadRemote, parseRemote, remoteGate, remoteConfigPath, remoteOrigins, viaProxy, REMOTE_OFF } from '../lib/remote.mjs';

const GOOD = { hosts: ['pc.tailnet.ts.net'], allowedLogins: ['Me@Example.com'] };
const remote = parseRemote(GOOD);
const PORT = 4321;
const gate = (headers, loopbackOk = false, r = remote) => remoteGate({ loopbackOk, headers, port: PORT, remote: r });
// What Tailscale Serve adds to every request it forwards (checked against tailscale 1.104.7), even
// when the client asks for them to be dropped with a "Connection:" header.
const SERVE = { 'x-forwarded-for': '100.64.0.9', 'x-forwarded-host': `127.0.0.1:${PORT}`, 'x-forwarded-proto': 'https', 'tailscale-headers-info': 'https://tailscale.com/s/serve-headers' };

test('remote: settings path defaults to ~/.jsspec/remote.json and JSSPEC_REMOTE overrides it', () => {
  assert.equal(remoteConfigPath({}), path.join(os.homedir(), '.jsspec', 'remote.json'));
  assert.equal(remoteConfigPath({ JSSPEC_REMOTE: 'D:\\x\\r.json' }), 'D:\\x\\r.json');
});

test('remote: good settings turn it on, lower-cased', () => {
  assert.equal(remote.enabled, true);
  assert.deepEqual(remote.hosts, ['pc.tailnet.ts.net']);
  assert.deepEqual(remote.allowedLogins, ['me@example.com']);
  assert.deepEqual(remoteOrigins(PORT, remote), [`https://pc.tailnet.ts.net:${PORT}`]);
  assert.deepEqual(remoteOrigins(PORT, REMOTE_OFF), []);
});

test('remote: bad settings turn it off', () => {
  for (const raw of [null, [], 'x', {}, { hosts: [] , allowedLogins: ['a@b.c'] }, { hosts: ['pc.ts.net'] }, { hosts: ['pc.ts.net'], allowedLogins: [] },
    { hosts: ['pc.ts.net:4180'], allowedLogins: ['a@b.c'] }, { hosts: ['https://pc.ts.net'], allowedLogins: ['a@b.c'] }, { hosts: ['*'], allowedLogins: ['a@b.c'] },
    { hosts: ['localhost'], allowedLogins: ['a@b.c'] }, { hosts: ['pc.ts.net'], allowedLogins: ['a@b.c, evil@x.y'] }, { hosts: ['pc.ts.net'], allowedLogins: [''] },
    { hosts: ['pc.ts.net'], allowedLogins: [42] }, { hosts: 'pc.ts.net', allowedLogins: ['a@b.c'] }]) {
    const r = parseRemote(raw);
    assert.equal(r.enabled, false, JSON.stringify(raw));
    assert.ok(r.reason);
  }
});

test('remote: missing or invalid remote.json means remote off; a BOM is fine', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'remote-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const missing = loadRemote(path.join(dir, 'nope.json'));
  assert.equal(missing.enabled, false);
  assert.equal(missing.reason, 'not set up');

  const broken = path.join(dir, 'broken.json');
  await fs.writeFile(broken, '{ "hosts": [');
  assert.equal(loadRemote(broken).enabled, false);

  const wrong = path.join(dir, 'wrong.json');
  await fs.writeFile(wrong, JSON.stringify({ hosts: ['pc.tailnet.ts.net'] }));
  assert.equal(loadRemote(wrong).enabled, false);

  const good = path.join(dir, 'good.json');
  await fs.writeFile(good, `\uFEFF${JSON.stringify(GOOD)}`);
  const r = loadRemote(good);
  assert.equal(r.enabled, true);
  assert.equal(r.file, good);

  // Remote off: a tailnet Host is just another unknown host.
  assert.deepEqual(gate({ host: `pc.tailnet.ts.net:${PORT}`, 'tailscale-user-login': 'me@example.com' }, false, missing), { ok: false, status: 421 });
});

test('remote: the gate', () => {
  const H = `pc.tailnet.ts.net:${PORT}`;
  // loopback with no proxy headers: this PC, with or without remote access set up
  assert.deepEqual(gate({ host: `127.0.0.1:${PORT}` }, true), { ok: true, remote: false });
  assert.deepEqual(gate({ host: `localhost:${PORT}`, accept: '*/*', 'user-agent': 'x', origin: `http://localhost:${PORT}` }, true), { ok: true, remote: false });
  assert.deepEqual(gate({ host: `127.0.0.1:${PORT}` }, true, REMOTE_OFF), { ok: true, remote: false });
  // tailnet host + allowed login (case-insensitive)
  assert.deepEqual(gate({ host: H, 'tailscale-user-login': 'me@example.com' }), { ok: true, remote: true, login: 'me@example.com' });
  assert.equal(gate({ host: H.toUpperCase(), 'tailscale-user-login': 'ME@EXAMPLE.COM' }).ok, true);
  // ... and with the proxy headers Serve always adds, which is how it really arrives
  assert.deepEqual(gate({ host: H, ...SERVE, 'x-forwarded-host': H, 'tailscale-user-login': 'me@example.com' }), { ok: true, remote: true, login: 'me@example.com' });
  assert.deepEqual(gate({ host: H, ...SERVE, 'x-forwarded-host': H, 'tailscale-user-login': 'other@example.com' }), { ok: false, status: 403 });
  // tailnet host + wrong, missing or odd login -> 403
  for (const login of ['other@example.com', undefined, '', 'me@example.com ', 'me@example.com, me@example.com', 'me@example.co']) {
    assert.deepEqual(gate({ host: H, 'tailscale-user-login': login }), { ok: false, status: 403 }, String(login));
  }
  assert.deepEqual(gate({ host: H, tailscale_user_login: 'me@example.com' }), { ok: false, status: 403 });
  // wrong port, no port, odd ports, other hosts -> 421 whatever the login says
  for (const host of [`pc.tailnet.ts.net:${PORT + 1}`, 'pc.tailnet.ts.net', `pc.tailnet.ts.net:0${PORT}`, `evil.example:${PORT}`, `pc.tailnet.ts.net.evil.example:${PORT}`,
    `x.pc.tailnet.ts.net:${PORT}`, `127.0.0.1:${PORT}`, '', undefined]) {
    assert.deepEqual(gate({ host, 'tailscale-user-login': 'me@example.com' }), { ok: false, status: 421 }, String(host));
  }
});

test('remote: a loopback Host that came through a proxy is not this PC (421), whoever is signed in', () => {
  // Serve passes the client's Host through untouched (and fills in 127.0.0.1:<port> when there is
  // none), so any tailnet device can send "Host: 127.0.0.1:<port>". The proxy headers give it away.
  const proxied = [
    SERVE, // a tagged device: no identity at all
    { ...SERVE, 'tailscale-user-login': 'evil@x.y' }, // a login that is not allowed
    { ...SERVE, 'tailscale-user-login': 'me@example.com' }, // even the allowed login: from the tailnet, use the tailnet name
    { 'x-forwarded-for': '100.64.0.9' }, { 'x-forwarded-host': 'pc.tailnet.ts.net' }, { 'x-forwarded-proto': 'https' }, { 'x-forwarded': 'for=100.64.0.9' },
    { 'tailscale-user-login': 'me@example.com' }, { 'tailscale-user-name': 'Me' }, { 'tailscale-headers-info': 'x' },
    { forwarded: 'for=100.64.0.9' }, { via: '1.1 proxy' }, { 'x-real-ip': '100.64.0.9' },
    // underscore spellings, which Node keeps as headers of their own
    { tailscale_user_login: 'me@example.com' }, { tailscale_headers_info: 'x' }, { x_forwarded_for: '100.64.0.9' }, { x_forwarded_host: 'x' }, { x_real_ip: '100.64.0.9' },
    // any letter case (Node lower-cases names, but a caller might not)
    { 'X-Forwarded-For': '100.64.0.9' }, { 'Tailscale-User-Login': 'me@example.com' }, { VIA: '1.1 proxy' }, { X_Real_IP: '100.64.0.9' },
  ];
  for (const extra of proxied) {
    for (const host of [`127.0.0.1:${PORT}`, `localhost:${PORT}`]) {
      assert.deepEqual(gate({ host, ...extra }, true), { ok: false, status: 421 }, `${host} ${JSON.stringify(extra)}`);
      assert.deepEqual(gate({ host, ...extra }, true, REMOTE_OFF), { ok: false, status: 421 }, `remote off: ${host} ${JSON.stringify(extra)}`);
    }
    assert.equal(viaProxy(extra), true, JSON.stringify(extra));
  }
});

test('remote: viaProxy ignores ordinary headers', () => {
  assert.equal(viaProxy({}), false);
  assert.equal(viaProxy(undefined), false);
  assert.equal(viaProxy({ host: `127.0.0.1:${PORT}`, accept: '*/*', 'user-agent': 'x', origin: 'x', referer: 'x', cookie: 'x', 'content-type': 'x', 'x-hub': '1',
    'x-forwarder': 'x', 'forwarded-by': 'x', 'via-x': 'x', 'x-real-ip-x': 'x', tailscale: 'x', 'my-tailscale-user': 'x', 'x-real': 'x' }), false);
});

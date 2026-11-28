// lib/remote.mjs is shared by every JS Spec app; this file is copied alongside it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { loadRemote, parseRemote, remoteGate, remoteConfigPath, remoteOrigins, REMOTE_OFF } from '../lib/remote.mjs';

const GOOD = { hosts: ['pc.tailnet.ts.net'], allowedLogins: ['Me@Example.com'] };
const remote = parseRemote(GOOD);
const PORT = 4321;
const gate = (headers, loopbackOk = false, r = remote) => remoteGate({ loopbackOk, headers, port: PORT, remote: r });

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
  // loopback: allowed, and Tailscale headers are ignored entirely
  assert.deepEqual(gate({ host: `127.0.0.1:${PORT}`, 'tailscale-user-login': 'evil@x.y' }, true), { ok: true, remote: false });
  // tailnet host + allowed login (case-insensitive)
  assert.deepEqual(gate({ host: H, 'tailscale-user-login': 'me@example.com' }), { ok: true, remote: true, login: 'me@example.com' });
  assert.equal(gate({ host: H.toUpperCase(), 'tailscale-user-login': 'ME@EXAMPLE.COM' }).ok, true);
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

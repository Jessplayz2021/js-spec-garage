// The build screen's stand (js-spec-idm#239): which maker built a car, and your own badge pictures.
import './fixtures/no-real-apps.mjs'; // never a real app or the internet
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

import { testServer } from './fixtures/test-server.mjs';
import { makerOf, standLines, MAKER_IDS } from '../lib/brands.mjs';
import { readBadge, isBadgePng, MAX_BADGE_BYTES, MAX_BADGE_SIDE } from '../lib/badges.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const id = (name) => makerOf(name)?.id ?? null;

test('the maker comes from its own name first, and the earliest one wins', () => {
  assert.deepEqual(makerOf('2001 Audi rs4'), { id: 'audi', name: 'Audi' });
  assert.equal(id('2003 Aston Martin DB7 GT'), 'aston-martin');
  assert.equal(id('Merc Benz SL65'), 'mercedes-benz');
  assert.equal(id('14 Lambo LP610-4'), 'lamborghini');
  assert.equal(id('2014 Volkswagen Golf R (Dream Golf)'), 'volkswagen');
  assert.equal(id('1997 Mitsubishi GTO'), 'mitsubishi');
  assert.equal(id('22 Acura NSX'), 'acura'); // not Honda, which the model alone would say
  assert.equal(id('Ford swapped BMW M3'), 'ford');
});

test('a name that leaves the maker out uses the model, misspelt ones included', () => {
  assert.equal(id('2019 488 Pista'), 'ferrari');
  assert.equal(id('2019 GT3 RS'), 'porsche');
  assert.equal(id('The other turbo s'), 'porsche');
  assert.equal(id('1997 Civic R'), 'honda');
  assert.equal(id('2023 GR Corolla'), 'toyota');
  assert.equal(id('challanger demon 170'), 'dodge');
  assert.equal(id('1997 R33 GT-R'), 'nissan');
});

test('no guessing: part of a word, a shared model name and nonsense all give nothing', () => {
  for (const name of ['', null, undefined, 'Mystery kit car', 'GTO', 'Turbo', 'Fordson tractor', 'Program car', 'Seating test', 'Minivan', '4880', '__proto__']) {
    assert.equal(makerOf(name), null, String(name));
  }
});

test('every car on the test board gets a maker', async () => {
  const { runs } = JSON.parse(await fs.readFile(path.join(ROOT, 'tests', 'fixtures', 'runs.json'), 'utf8'));
  assert.deepEqual([...new Set(runs.map((r) => r.car))].filter((c) => !makerOf(c)), []);
});

test('long names go on two lines, split near the middle', () => {
  assert.deepEqual(standLines('Porsche'), ['Porsche']);
  assert.deepEqual(standLines('Aston Martin'), ['Aston Martin']);
  assert.deepEqual(standLines('  Mystery   kit car '), ['Mystery', 'kit car']);
  assert.deepEqual(standLines('Koenigseggagera'), ['Koenigseggagera']);
});

// ---------- badge pictures: a plain made-up square, never a real badge ----------

function png(w = 4, h = 4) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body) >>> 0, body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 0, 0, 0, 0], 8);
  const rows = zlib.deflateSync(Buffer.alloc(Math.min(w * h + h, 4096)));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', rows), chunk('IEND', Buffer.alloc(0))]);
}

let dir, badges, srv, port;
const get = (p, method = 'GET') => new Promise((resolve, reject) => {
  http.request({ host: '127.0.0.1', port, path: p, method, headers: { host: `127.0.0.1:${port}` } }, (res) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
  }).on('error', reject).end();
});

before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'garage-badges-'));
  badges = path.join(dir, 'badges');
  await fs.mkdir(badges);
  await fs.writeFile(path.join(dir, 'secret.png'), png());
  await fs.writeFile(path.join(badges, 'audi.png'), png());
  await fs.writeFile(path.join(badges, 'bmw.png'), '<svg onload="alert(1)"></svg>'.padEnd(64));
  await fs.writeFile(path.join(badges, 'ford.png'), Buffer.concat([png(), Buffer.alloc(MAX_BADGE_BYTES)]));
  await fs.writeFile(path.join(badges, 'fiat.png'), png(MAX_BADGE_SIDE + 1, 4));
  await fs.writeFile(path.join(badges, 'kia.png'), '');
  await fs.writeFile(path.join(badges, 'notamaker.png'), png());
  await fs.mkdir(path.join(badges, 'seat.png'));
  srv = testServer({ badgeDir: badges });
  port = await new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
});
after(async () => {
  await new Promise((r) => srv.close(r));
  await fs.rm(dir, { recursive: true, force: true });
});

test('a good badge is served as a PNG, with the usual headers', async () => {
  const r = await get('/badges/audi.png');
  assert.equal(r.status, 200);
  assert.equal(r.headers['content-type'], 'image/png');
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  assert.deepEqual(r.body, png());
});

test('missing, fake, too big, too wide, empty, a folder, or not a maker: no badge', async () => {
  for (const name of ['honda', 'bmw', 'ford', 'fiat', 'kia', 'seat', 'notamaker']) {
    const r = await get(`/badges/${name}.png`);
    assert.equal(r.status, 204, name);
    assert.equal(r.body.length, 0, name);
  }
});

test('nothing outside the folder can be reached, and nothing can be sent to it', async () => {
  for (const p of ['/badges/../secret.png', '/badges/..%2fsecret.png', '/badges/%2e%2e/secret.png', '/badges/..%5csecret.png', '/badges/', '/badges/audi.svg', '/badges/AUDI.png', '/badges/audi.png/x']) {
    assert.equal((await get(p)).status, 404, p);
  }
  for (const evil of ['../secret', 'secret', '..', '', null, '__proto__']) assert.equal(await readBadge(badges, evil), null);
  for (const method of ['POST', 'PUT', 'DELETE']) assert.equal((await get('/badges/audi.png', method)).status, 404, method);
  assert.deepEqual(await fs.readFile(path.join(badges, 'audi.png')), png());
});

test('a link to a file somewhere else is ignored', async (t) => {
  try { await fs.symlink(path.join(dir, 'secret.png'), path.join(badges, 'mazda.png')); } catch { return t.skip('this PC does not allow links'); }
  assert.equal(await readBadge(badges, 'mazda'), null);
});

test('no badge folder at all is fine', async () => {
  assert.equal(await readBadge(path.join(dir, 'nope'), 'audi'), null);
  assert.equal(await readBadge(null, 'audi'), null);
  assert.equal(isBadgePng(Buffer.alloc(0)), false);
});

test('maker ids are safe file names, and no badge picture is in the repo', async () => {
  for (const m of MAKER_IDS) assert.match(m, /^[a-z]+(-[a-z]+)*$/);
  assert.equal(new Set(MAKER_IDS).size, MAKER_IDS.length);
  assert.match(await fs.readFile(path.join(ROOT, '.gitignore'), 'utf8'), /^data\/$/m);
});

// FH6 Data Out: packet parsing, the 2-second sighting rule, de-duplication, caps, the 127.0.0.1
// bind and the files it writes. Times are passed in, so no test waits on the clock.
import './fixtures/no-real-apps.mjs'; // never a real app or the internet
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { parsePacket, SightingTracker, recordSighting, raisePeaks, emptyLog, carForOrdinal, sightingKey, OFFSETS } from '../lib/telemetry.mjs';
import { TelemetryRecorder, BIND_ADDRESS, UNKNOWN_CAP } from '../lib/telemetry-udp.mjs';
import { renameWithRetry, saveJsonAtomic } from '../lib/jsonfile.mjs';
import { dashPacket, HP } from './fixtures/dataout.mjs';

const tmp = async (t) => {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'garage-telemetry-'));
  t.after(() => fs.rm(d, { recursive: true, force: true }));
  return d;
};
const readJson = async (f) => JSON.parse(await fs.readFile(f, 'utf8'));

test('telemetry: a 324-byte packet from the J50 reads at the documented offsets', () => {
  const p = parsePacket(dashPacket({ timestampMs: 123456, speed: 41.5, power: 300 * HP, torque: 620.4, gear: 4, accel: 255, steer: -12, lap: 3 }));
  assert.equal(p.ok, true);
  assert.equal(p.format, 'dash324');
  assert.equal(p.raceOn, true);
  assert.equal(p.timestampMs, 123456);
  assert.deepEqual(p.car, { ordinal: 3226, pi: 772, carClass: 'S1', classIndex: 4, drivetrain: 'RWD', cylinders: 8 });
  assert.ok(Math.abs(p.dash.speedMs - 41.5) < 1e-4);
  assert.ok(Math.abs(p.dash.powerW / HP - 300) < 0.01);
  assert.ok(Math.abs(p.dash.torqueNm - 620.4) < 1e-3);
  assert.equal(p.dash.gear, 4);
  assert.equal(p.dash.accel, 255);
  assert.equal(p.dash.steer, -12);
  assert.equal(p.dash.lap, 3);
  assert.deepEqual([OFFSETS.carOrdinal, OFFSETS.pi, OFFSETS.power, OFFSETS.torque], [212, 220, 260, 264]);
});

test('telemetry: drivetrains, classes from the PI, and an S2 swap', () => {
  assert.equal(parsePacket(dashPacket({ drivetrain: 0 })).car.drivetrain, 'FWD');
  assert.equal(parsePacket(dashPacket({ drivetrain: 2 })).car.drivetrain, 'AWD');
  const s2 = parsePacket(dashPacket({ pi: 808, classIndex: 5, cylinders: 12 })).car;
  assert.equal(s2.carClass, 'S2');
  assert.equal(s2.cylinders, 12);
});

test('telemetry: truncated, long and odd input never crashes', () => {
  for (const len of [0, 1, 232, 311, 323, 325, 331, 1500]) {
    const r = parsePacket(Buffer.alloc(len, 0xff));
    assert.equal(r.ok, false, `length ${len}`);
    assert.equal(r.reason, 'unknown-length');
    assert.equal(r.length, len);
  }
  for (const bad of [null, undefined, 'x'.repeat(324), 324, {}, { length: 324 }, [1, 2, 3]]) {
    assert.equal(parsePacket(bad).ok, false);
  }
  // Menus send zeros; garbage sends nonsense. Neither is a car.
  assert.equal(parsePacket(Buffer.alloc(324)).car, null);
  assert.equal(parsePacket(dashPacket({ pi: 0 })).car, null);
  assert.equal(parsePacket(dashPacket({ ordinal: -5 })).car, null);
  assert.equal(parsePacket(dashPacket({ drivetrain: 9 })).car, null);
  assert.equal(parsePacket(dashPacket({ cylinders: 400 })).car, null);
  const nan = parsePacket(dashPacket({ power: NaN, torque: Infinity }));
  assert.equal(nan.dash.powerW, null);
  assert.equal(nan.dash.torqueNm, null);
  for (let i = 0; i < 200; i++) {
    const b = Buffer.alloc(324);
    for (let j = 0; j < 324; j++) b[j] = (i * 31 + j * 17) & 0xff;
    assert.doesNotThrow(() => parsePacket(b));
  }
});

test('telemetry: a build counts after more than 2 seconds of driving, once', () => {
  const tr = new SightingTracker();
  const pk = parsePacket(dashPacket({ power: 250 * HP, torque: 500 }));
  for (let at = 0; at <= 2000; at += 100) assert.equal(tr.feed(pk, at), null, `at ${at} ms`);
  const s = tr.feed(pk, 2016);
  assert.equal(s.type, 'sighting');
  assert.deepEqual([s.ordinal, s.pi, s.carClass, s.drivetrain, s.cylinders, s.peakHp, s.peakTorqueNm], [3226, 772, 'S1', 'RWD', 8, 250, 500]);
  assert.equal(tr.feed(pk, 2100), null, 'reported once per stretch');
  const more = tr.feed(parsePacket(dashPacket({ power: 640 * HP, torque: 750 })), 2200);
  assert.deepEqual(more, { type: 'peak', key: s.key, peakHp: 640, peakTorqueNm: 750 });
  assert.equal(tr.feed(parsePacket(dashPacket({ power: 100 * HP })), 2300), null, 'peaks never go down');
});

test('telemetry: menus, pauses, gaps and a different build start the clock again', () => {
  const tr = new SightingTracker();
  const pk = parsePacket(dashPacket());
  tr.feed(pk, 0);
  tr.feed(parsePacket(dashPacket({ raceOn: 0 })), 1500);
  assert.equal(tr.feed(pk, 2500), null, 'IsRaceOn 0 resets');
  assert.equal(tr.feed(pk, 4400), null, 'a 1.9 s gap resets too');
  assert.equal(tr.feed(parsePacket(dashPacket({ pi: 796 })), 4500), null, 'a new PI is a new build');
  const light = parsePacket(dashPacket({ pi: 796 }));
  for (let at = 4600; at <= 6500; at += 100) assert.equal(tr.feed(light, at), null);
  assert.equal(tr.feed(light, 6600).type, 'sighting');
  assert.equal(new SightingTracker().feed(light, 0), null);
  const jumpy = new SightingTracker();
  jumpy.feed(light, 0);
  assert.equal(jumpy.feed(light, 2500), null, 'one packet 2.5 s later is a gap, not 2.5 s of driving');
  // Negative power (engine braking) is 0, not a peak.
  const neg = new SightingTracker();
  const braking = parsePacket(dashPacket({ power: -50 * HP, torque: -80 }));
  for (let at = 0; at <= 2000; at += 250) neg.feed(braking, at);
  const nb = neg.feed(braking, 2250);
  assert.deepEqual([nb.type, nb.peakHp, nb.peakTorqueNm], ['sighting', 0, 0]);
});

test('telemetry: one row per distinct build, peaks kept, capped', () => {
  const log = emptyLog();
  const car = { ordinal: 3226, pi: 772, carClass: 'S1', classIndex: 4, drivetrain: 'RWD', cylinders: 8 };
  const s = (over = {}) => ({ ...car, ...over, key: sightingKey({ ...car, ...over }), peakHp: over.peakHp ?? 600, peakTorqueNm: 700 });
  recordSighting(log, s(), '2026-12-02T10:00:00.000Z');
  recordSighting(log, s({ peakHp: 650 }), '2026-12-02T10:05:00.000Z');
  recordSighting(log, s({ peakHp: 500 }), '2026-12-02T10:06:00.000Z');
  assert.equal(log.sightings.length, 1);
  assert.deepEqual([log.sightings[0].seen, log.sightings[0].peakHp, log.sightings[0].firstSeen, log.sightings[0].lastSeen], [3, 650, '2026-12-02T10:00:00.000Z', '2026-12-02T10:06:00.000Z']);
  recordSighting(log, s({ pi: 796 }), '2026-12-02T10:07:00.000Z');
  recordSighting(log, s({ drivetrain: 'AWD' }), '2026-12-02T10:08:00.000Z');
  recordSighting(log, s({ cylinders: 12, pi: 808, carClass: 'S2' }), '2026-12-02T10:09:00.000Z');
  assert.equal(log.sightings.length, 4);
  assert.equal(raisePeaks(log, sightingKey({ ...car, pi: 796 }), 900, 10), true);
  assert.equal(raisePeaks(log, 'nope', 1, 1), false);
  const small = emptyLog();
  for (let i = 0; i < 5; i++) recordSighting(small, s({ pi: 700 + i }), `2026-12-02T10:0${i}:00.000Z`, 3);
  assert.deepEqual(small.sightings.map((x) => x.pi), [702, 703, 704], 'the oldest builds go first');
});

test('telemetry: ordinals - built-in J50, your own link wins', () => {
  assert.deepEqual(carForOrdinal({ ordinals: {} }, 3226), { car: '2017 Ferrari J50', source: 'built-in' });
  assert.equal(carForOrdinal({ ordinals: {} }, 1), null);
  assert.deepEqual(carForOrdinal({ ordinals: { 3226: { car: 'Mine' } } }, 3226), { car: 'Mine', source: 'linked' });
});

test('telemetry recorder: packets in, sightings and odd lengths saved to data/', async (t) => {
  const dir = await tmp(t);
  const rec = await new TelemetryRecorder({ dataDir: dir, saveEveryMs: 0, now: () => 5000 }).load();
  const T0 = Date.parse('2026-12-02T12:00:00.000Z');
  for (let at = 0; at <= 2100; at += 50) rec.handle(dashPacket({ power: 600 * HP, torque: 700 }), T0 + at);
  assert.equal(rec.handle(dashPacket({ power: 650 * HP, torque: 720 }), T0 + 2200), 'peak');
  await rec.flush();
  const log = await readJson(path.join(dir, 'telemetry.json'));
  assert.equal(log.sightings.length, 1);
  assert.deepEqual([log.sightings[0].ordinal, log.sightings[0].pi, log.sightings[0].peakHp, log.sightings[0].peakTorqueNm, log.sightings[0].firstSeen], [3226, 772, 650, 720, '2026-12-02T12:00:02.050Z']);
  assert.equal(rec.sightings()[0].car.car, '2017 Ferrari J50');

  // Unknown lengths: logged once each, with a hex sample, capped.
  assert.equal(rec.handle(Buffer.alloc(311, 0xab), T0 + 3000), 'unknown');
  assert.equal(rec.handle(Buffer.alloc(311, 0xab), T0 + 3001), 'unknown');
  for (let n = 0; n < UNKNOWN_CAP + 5; n++) rec.handle(Buffer.alloc(400 + n), T0 + 4000 + n);
  await rec.unknown.queue;
  const unknown = await readJson(path.join(dir, 'telemetry-unknown.json'));
  assert.equal(unknown.lengths.length, UNKNOWN_CAP);
  assert.equal(unknown.lengths.filter((u) => u.length === 311).length, 1);
  assert.equal(unknown.lengths[0].sampleHex, 'ab'.repeat(64));
  assert.equal(rec.status().packets, 43 + 1 + 2 + UNKNOWN_CAP + 5);

  // Links persist.
  await rec.linkOrdinal(1234, '2004 Some Car');
  const again = await new TelemetryRecorder({ dataDir: dir }).load();
  assert.equal(carForOrdinal(again.ordinals.data, 1234).car, '2004 Some Car');
  assert.equal(again.log.data.sightings.length, 1);
});

// The listener's own socket is bound for real (port 0, never 5300) so its address can be checked.
// No test opens a socket of its own: packets go to the listener's message handler directly.
test('telemetry recorder: binds to 127.0.0.1 only (port 0) and handles what arrives', async (t) => {
  const dir = await tmp(t);
  let clock = 0;
  const rec = await new TelemetryRecorder({ dataDir: dir, saveEveryMs: 0, now: () => clock }).load();
  t.after(() => rec.stop());
  const st = await rec.start(0);
  assert.equal(st.listening, true);
  assert.equal(st.address, '127.0.0.1');
  assert.equal(rec.socket.address().address, '127.0.0.1');
  assert.ok(st.port > 0 && st.port !== 5300);

  const results = [];
  const orig = rec.handle.bind(rec);
  rec.handle = (msg, at) => { const r = orig(msg, at); results.push(r); return r; };
  rec.socket.emit('message', dashPacket(), { address: '127.0.0.1', family: 'IPv4', port: 1, size: 324 });
  assert.deepEqual(results, ['packet'], 'the socket\'s message event reaches handle()');
  clock = 500;
  const s = rec.status();
  assert.equal(s.packets, 1);
  assert.equal(s.packetsPerSec, 1);
  assert.equal(s.lastLength, 324);
  assert.equal(s.lastCar.car.car, '2017 Ferrari J50');
  clock = 5000;
  assert.equal(rec.status().packetsPerSec, 0, 'packets/s falls when nothing arrives');
  await rec.stop();
  assert.equal(rec.status().listening, false);
});

test('telemetry recorder: asks for 127.0.0.1 every time, and a busy port is a clear error', async (t) => {
  const dir = await tmp(t);
  const binds = [];
  const fakeSocket = (busy) => () => {
    const s = new EventEmitter();
    s.bind = (opts, cb) => { binds.push(opts); if (busy) queueMicrotask(() => s.emit('error', Object.assign(new Error('bind EADDRINUSE'), { code: 'EADDRINUSE' }))); else queueMicrotask(cb); };
    s.address = () => ({ address: binds.at(-1).address, port: binds.at(-1).port });
    s.close = (cb) => cb?.();
    return s;
  };
  const ok = await new TelemetryRecorder({ dataDir: dir, createSocket: fakeSocket(false) }).load();
  await ok.start(5300); // a fake socket: nothing is really bound
  assert.deepEqual(binds[0], { port: 5300, address: BIND_ADDRESS, exclusive: true });
  await ok.stop();
  const busy = await new TelemetryRecorder({ dataDir: dir, createSocket: fakeSocket(true) }).load();
  await assert.rejects(busy.start(5301), /already in use/);
  assert.equal(busy.listening, false);
  assert.equal(binds[1].address, '127.0.0.1');
  await assert.rejects(busy.start(80), /1024 to 65535/);
});

test('atomic save: rename is retried on EPERM/EBUSY/EACCES, not on other errors', async (t) => {
  let n = 0;
  const flaky = async () => { n++; if (n < 3) throw Object.assign(new Error('locked'), { code: n === 1 ? 'EPERM' : 'EBUSY' }); };
  await renameWithRetry('a', 'b', { rename: flaky, pause: async () => {} });
  assert.equal(n, 3);
  let m = 0;
  const gone = async () => { m++; throw Object.assign(new Error('nope'), { code: 'ENOENT' }); };
  await assert.rejects(renameWithRetry('a', 'b', { rename: gone, pause: async () => {} }), /nope/);
  assert.equal(m, 1);
  let k = 0;
  const stuck = async () => { k++; throw Object.assign(new Error('still locked'), { code: 'EACCES' }); };
  await assert.rejects(renameWithRetry('a', 'b', { rename: stuck, pause: async () => {}, tries: 4 }), /still locked/);
  assert.equal(k, 4);

  const dir = await tmp(t);
  const file = path.join(dir, 'sub', 'x.json');
  await saveJsonAtomic(file, { a: 1 });
  assert.deepEqual(await readJson(file), { a: 1 });
  assert.deepEqual((await fs.readdir(path.dirname(file))).filter((f) => f.endsWith('.tmp')), []);
});

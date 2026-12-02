// The Data Out listener: a UDP socket on 127.0.0.1 (never any other address) that feeds packets
// to lib/telemetry.mjs and saves build sightings to data/telemetry.json. Off unless you switch it
// on in Settings. It only listens: nothing is ever sent back to the game.

import dgram from 'node:dgram';
import path from 'node:path';
import { JsonFile } from './jsonfile.mjs';
import {
  parsePacket, hexSample, SightingTracker, recordSighting, raisePeaks, normaliseLog, emptyLog,
  emptyOrdinals, normaliseOrdinals, carForOrdinal, isPort, DEFAULT_TELEMETRY_PORT, SIGHTINGS_CAP,
} from './telemetry.mjs';

export const BIND_ADDRESS = '127.0.0.1';
export const UNKNOWN_CAP = 20; // distinct odd packet lengths kept in data/telemetry-unknown.json
const MAX_PACKET = 4096;

export class TelemetryRecorder {
  /**
   * @param dataDir       where telemetry.json, telemetry-unknown.json and ordinals.json live
   * @param now           clock in ms (injectable, so tests never wait on real time)
   * @param createSocket  dgram.createSocket (injectable)
   * @param saveEveryMs   how often raised peaks are written (sightings themselves are written at once)
   */
  constructor({ dataDir, now = Date.now, createSocket = dgram.createSocket, saveEveryMs = 5000, cap = SIGHTINGS_CAP, minMs = 2000 } = {}) {
    this.now = now;
    this.createSocket = createSocket;
    this.saveEveryMs = saveEveryMs;
    this.cap = cap;
    this.log = new JsonFile(path.join(dataDir, 'telemetry.json'), emptyLog, { normalise: normaliseLog });
    this.unknown = new JsonFile(path.join(dataDir, 'telemetry-unknown.json'), () => ({ version: 1, lengths: [] }), { normalise: (d) => ({ version: 1, lengths: Array.isArray(d?.lengths) ? d.lengths : [] }) });
    this.ordinals = new JsonFile(path.join(dataDir, 'ordinals.json'), emptyOrdinals, { normalise: normaliseOrdinals });
    this.tracker = new SightingTracker({ minMs });
    this.socket = null;
    this.port = null;
    this.error = '';
    this.packets = 0;
    this.recent = [];
    this.lastAt = null;
    this.lastLength = null;
    this.lastCar = null;
    this.raceOn = false;
    this.peaks = new Map(); // key -> { peakHp, peakTorqueNm } waiting to be written
    this.timer = null;
    this.loggedLengths = new Set();
  }

  async load() {
    await Promise.all([this.log.load(), this.unknown.load(), this.ordinals.load()]);
    for (const u of this.unknown.data.lengths) this.loggedLengths.add(u.length);
    return this;
  }

  get listening() { return !!this.socket; }

  /** Start listening on 127.0.0.1:<port>. Port 0 picks a free port (tests). */
  start(port = DEFAULT_TELEMETRY_PORT) {
    if (!(port === 0 || isPort(port))) return Promise.reject(Object.assign(new Error('The telemetry port must be a whole number from 1024 to 65535.'), { status: 400 }));
    if (this.socket) {
      if (port === this.port || port === 0) return Promise.resolve(this.status());
      return this.stop().then(() => this.start(port));
    }
    return new Promise((resolve, reject) => {
      const sock = this.createSocket({ type: 'udp4', reuseAddr: false });
      let bound = false;
      sock.on('error', (err) => {
        if (!bound) {
          sock.close?.();
          this.error = err.code === 'EADDRINUSE'
            ? `Port ${port} is already in use on this PC (another telemetry app, such as SimHub, may be listening). Close it or pick another port in Settings and in FH6.`
            : `Couldn't listen for Data Out: ${err.message}`;
          reject(Object.assign(new Error(this.error), { status: 409 }));
          return;
        }
        this.error = `Data Out listener stopped: ${err.message}`;
        this.stop().catch(() => {});
      });
      sock.on('message', (msg) => this.handle(msg, this.now()));
      sock.bind({ port, address: BIND_ADDRESS, exclusive: true }, () => {
        bound = true;
        this.socket = sock;
        this.port = sock.address().port;
        this.error = '';
        resolve(this.status());
      });
    });
  }

  async stop() {
    const sock = this.socket;
    this.socket = null;
    this.port = null;
    this.tracker.reset();
    this.recent = [];
    if (sock) await new Promise((r) => { try { sock.close(r); } catch { r(); } });
    await this.flush();
  }

  /** One UDP payload. Returns what happened, for tests: 'unknown' | 'ignored' | 'sighting' | 'peak' | 'packet'. */
  handle(msg, at) {
    this.packets++;
    this.lastAt = at;
    this.lastLength = msg?.length ?? 0;
    this.recent.push(at);
    while (this.recent.length && this.recent[0] <= at - 1000) this.recent.shift();
    if (this.recent.length > 1000) this.recent.splice(0, this.recent.length - 1000);
    let p;
    try {
      p = parsePacket(msg);
    } catch {
      p = { ok: false, reason: 'unknown-length', length: this.lastLength };
    }
    if (!p.ok) {
      this.#logUnknown(msg, at);
      return 'unknown';
    }
    this.raceOn = p.raceOn;
    if (p.car) this.lastCar = p.car;
    const ev = this.tracker.feed(p, at);
    if (!ev) return p.raceOn && p.car ? 'packet' : 'ignored';
    if (ev.type === 'sighting') {
      this.peaks.delete(ev.key);
      this.log.mutate((log) => recordSighting(log, ev, new Date(at).toISOString(), this.cap)).catch((err) => { this.error = `Couldn't save a sighting: ${err.message}`; });
      return 'sighting';
    }
    this.peaks.set(ev.key, { peakHp: ev.peakHp, peakTorqueNm: ev.peakTorqueNm });
    this.#scheduleFlush();
    return 'peak';
  }

  #scheduleFlush() {
    if (this.timer || !this.saveEveryMs) return;
    this.timer = setTimeout(() => { this.timer = null; this.flush().catch(() => {}); }, this.saveEveryMs);
    this.timer.unref?.();
  }

  /** Write raised peaks now. */
  async flush() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    await this.log.queue; // a sighting still being saved must land first
    if (!this.peaks.size) return;
    const peaks = [...this.peaks];
    this.peaks.clear();
    await this.log.mutate((log) => { for (const [key, pk] of peaks) raisePeaks(log, key, pk.peakHp, pk.peakTorqueNm); });
  }

  #logUnknown(msg, at) {
    const length = msg?.length ?? 0;
    if (this.loggedLengths.has(length) || this.loggedLengths.size >= UNKNOWN_CAP) return;
    this.loggedLengths.add(length);
    const sample = msg instanceof Uint8Array ? hexSample(msg.subarray(0, Math.min(msg.length, MAX_PACKET))) : '';
    this.unknown.mutate((d) => {
      if (d.lengths.some((u) => u.length === length) || d.lengths.length >= UNKNOWN_CAP) return;
      d.lengths.push({ length, firstSeen: new Date(at).toISOString(), sampleHex: sample });
    }).catch(() => {});
  }

  /** Sightings, newest first, with the car name when the ordinal is linked or known. */
  sightings() {
    return this.log.data.sightings.slice().sort((a, b) => (a.lastSeen < b.lastSeen ? 1 : a.lastSeen > b.lastSeen ? -1 : 0))
      .map((s) => ({ ...s, car: carForOrdinal(this.ordinals.data, s.ordinal) }));
  }

  linkOrdinal(ordinal, car) {
    return this.ordinals.mutate((d) => {
      d.ordinals[String(ordinal)] = { car, linkedAt: new Date(this.now()).toISOString() };
      return { ordinal, car };
    });
  }

  unlinkOrdinal(ordinal) {
    return this.ordinals.mutate((d) => {
      const had = !!d.ordinals[String(ordinal)];
      delete d.ordinals[String(ordinal)];
      return had;
    });
  }

  status() {
    const at = this.now();
    const perSec = this.recent.filter((t) => t > at - 1000).length;
    return {
      listening: this.listening,
      address: BIND_ADDRESS,
      port: this.port,
      packets: this.packets,
      packetsPerSec: this.listening ? perSec : 0,
      lastPacketAt: this.lastAt === null ? null : new Date(this.lastAt).toISOString(),
      lastLength: this.lastLength,
      raceOn: this.raceOn && this.lastAt !== null && at - this.lastAt < 2000, // "driving now" only while packets keep coming
      lastCar: this.lastCar ? { ...this.lastCar, car: carForOrdinal(this.ordinals.data, this.lastCar.ordinal) } : null,
      sightings: this.log.data.sightings.length,
      unknownLengths: this.unknown.data.lengths.map((u) => u.length),
      error: this.error,
      problem: [this.log.problem, this.ordinals.problem].filter(Boolean).join(' '),
    };
  }
}

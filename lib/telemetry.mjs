// FH6 "Data Out" telemetry: reading the packets and turning them into "build sightings".
// Pure functions and plain objects, no I/O (the UDP listener is lib/telemetry-udp.mjs).
//
// The only source is the game's own Data Out feature: you switch it on in FH6's settings and the
// game sends UDP packets to the IP and port you give it. Garage never reads the game's files,
// install folder or memory, and never sends anything to the game.
//
// ---- Packet layout ----
// Forza Horizon 4/5 send one 324-byte "Dash" packet, little-endian. A capture from FH6 (2 Dec
// 2026, 8,405 packets, all 324 bytes) decodes correctly at these offsets: CarOrdinal 3226 for the
// 2017 Ferrari J50, PI 772, class 4 (S1), drivetrain 1 (RWD), 8 cylinders.
//
//   offset type  field                       offset type  field
//      0   s32   IsRaceOn (1 = driving)         232   s32   Horizon field: CarCategory (FH5),
//      4   u32   TimestampMS                                CarGroup (FH6, per community notes)
//      8   f32   EngineMaxRpm                   236   f32   Horizon field (FH6: SmashableVelDiff)
//     12   f32   EngineIdleRpm                  240   f32   Horizon field (FH6: SmashableMass)
//     16   f32   CurrentEngineRpm               244   f32   PositionX, 248 Y, 252 Z (m)
//     20   f32   AccelerationX/Y/Z  (to 31)     256   f32   Speed (m/s)
//     32   f32   VelocityX/Y/Z      (to 43)     260   f32   Power (W)
//     44   f32   AngularVelocity XYZ (to 55)    264   f32   Torque (Nm)
//     56   f32   Yaw, Pitch, Roll   (to 67)     268   f32   TireTemp FL/FR/RL/RR (to 283)
//     68   f32   NormSuspensionTravel x4        284   f32   Boost
//     84   f32   TireSlipRatio x4               288   f32   Fuel (0-1)
//    100   f32   WheelRotationSpeed x4          292   f32   DistanceTraveled (m)
//    116   s32   WheelOnRumbleStrip x4          296   f32   BestLap, 300 LastLap, 304 CurrentLap
//    132   f32   WheelInPuddleDepth x4          308   f32   CurrentRaceTime (s)
//    148   f32   SurfaceRumble x4               312   u16   LapNumber
//    164   f32   TireSlipAngle x4               314   u8    RacePosition
//    180   f32   TireCombinedSlip x4            315   u8    Accel, 316 Brake, 317 Clutch,
//    196   f32   SuspensionTravelMeters x4                  318 HandBrake, 319 Gear
//    212   s32   CarOrdinal                     320   s8    Steer
//    216   s32   CarClass (0 = D ... 4 = S1)    321   s8    NormalizedDrivingLine
//    220   s32   CarPerformanceIndex            322   s8    NormalizedAIBrakeDifference
//    224   s32   DrivetrainType (0 FWD 1 RWD 2 AWD)  323  -  padding (total 324)
//    228   s32   NumCylinders
//
// Sources (credit to Turn 10 / Playground Games for the format and to the community for the
// Horizon offsets):
//   - Forza Motorsport 7 "Data Out" feature details (Sled 0-231 and Dash fields):
//     https://forums.forza.net/t/forza-motorsport-7-data-out-feature-details/74013
//   - Forza Horizon 6 "Data Out" documentation (324 bytes, fixed format; CarGroup,
//     SmashableVelDiff and SmashableMass are the Horizon-only fields):
//     https://support.forza.net/hc/en-us/articles/51744149102611-Forza-Horizon-6-Data-Out-Documentation
//   - A community FH6 field list that matches the offsets above:
//     https://github.com/Yotshiba/FH6_TELEMETRY/blob/main/fh6_telemetry/constants.py
//
// CarClass numbers above S1 are assumed (5 = S2, then R/X); Garage takes the class from the PI
// instead, which is what the game shows, and keeps the raw number alongside.

import { classForPi } from './classes.mjs';

export const DASH_LENGTH = 324;
export const W_PER_HP = 745.699872; // mechanical horsepower
export const DRIVETRAIN_NAMES = ['FWD', 'RWD', 'AWD'];
export const CLASS_INDEX_GUESS = ['D', 'C', 'B', 'A', 'S1', 'S2']; // 0-5; above that is unconfirmed

/** Byte offsets this module reads (see the table above). */
export const OFFSETS = Object.freeze({
  isRaceOn: 0, timestampMs: 4, engineMaxRpm: 8, currentRpm: 16,
  carOrdinal: 212, carClass: 216, pi: 220, drivetrain: 224, cylinders: 228,
  horizonGroup: 232, speed: 256, power: 260, torque: 264, boost: 284, fuel: 288,
  distance: 292, lapNumber: 312, accel: 315, brake: 316, clutch: 317, handbrake: 318, gear: 319, steer: 320,
});

const finite = (n) => (Number.isFinite(n) ? n : null);

/**
 * Read one UDP payload. Never throws.
 *   { ok: true, format: 'dash324', raceOn, car: {...} | null, dash: {...} }
 *   { ok: false, reason: 'unknown-length' | 'not-a-buffer', length }
 * `car` is null when the car fields don't look real (menus send zeros), with `odd` saying why.
 */
export function parsePacket(buf) {
  if (!buf || typeof buf.length !== 'number' || !(buf instanceof Uint8Array)) return { ok: false, reason: 'not-a-buffer', length: 0 };
  if (buf.length !== DASH_LENGTH) return { ok: false, reason: 'unknown-length', length: buf.length };
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const i32 = (o) => v.getInt32(o, true);
  const f32 = (o) => finite(v.getFloat32(o, true));
  const O = OFFSETS;
  const raceOn = i32(O.isRaceOn) === 1;
  const ordinal = i32(O.carOrdinal);
  const classIndex = i32(O.carClass);
  const pi = i32(O.pi);
  const dtIndex = i32(O.drivetrain);
  const cylinders = i32(O.cylinders);
  let car = null;
  let odd = '';
  if (!(ordinal > 0 && ordinal < 10_000_000)) odd = 'car ordinal';
  else if (!(pi >= 100 && pi <= 999)) odd = 'PI';
  else if (!(dtIndex >= 0 && dtIndex <= 2)) odd = 'drivetrain';
  else if (!(cylinders >= 0 && cylinders <= 16)) odd = 'cylinders';
  else if (!(classIndex >= 0 && classIndex <= 9)) odd = 'class';
  else car = { ordinal, pi, carClass: classForPi(pi), classIndex, drivetrain: DRIVETRAIN_NAMES[dtIndex], cylinders };
  const power = f32(O.power);
  const torque = f32(O.torque);
  return {
    ok: true,
    format: 'dash324',
    length: buf.length,
    raceOn,
    timestampMs: v.getUint32(O.timestampMs, true),
    car,
    odd,
    dash: {
      rpm: f32(O.currentRpm),
      maxRpm: f32(O.engineMaxRpm),
      speedMs: f32(O.speed),
      powerW: power,
      torqueNm: torque,
      boost: f32(O.boost),
      fuel: f32(O.fuel),
      distanceM: f32(O.distance),
      lap: v.getUint16(O.lapNumber, true),
      accel: buf[O.accel],
      brake: buf[O.brake],
      clutch: buf[O.clutch],
      handbrake: buf[O.handbrake],
      gear: buf[O.gear],
      steer: v.getInt8(O.steer),
      horizonGroup: i32(O.horizonGroup),
    },
  };
}

/** The first `max` bytes as hex, for logging a packet we don't understand. */
export const hexSample = (buf, max = 64) => Buffer.from(buf.subarray(0, max)).toString('hex');

export const sightingKey = (car) => `${car.ordinal}|${car.pi}|${car.carClass}|${car.drivetrain}|${car.cylinders}`;
export const toHp = (w) => (Number.isFinite(w) && w > 0 ? w / W_PER_HP : 0); // negative power (overrun) counts as 0

/**
 * Watches the packet stream for builds. A build (car ordinal + PI + class + drivetrain +
 * cylinders) becomes a sighting once it has been seen continuously, with IsRaceOn = 1, for more
 * than `minMs`. A packet with IsRaceOn = 0, a different build or a gap over `gapMs` starts again.
 * Times come from the caller (`at`, in ms), so this never reads the clock itself.
 *
 * feed() returns null, { type: 'sighting', ... } once per stretch, or { type: 'peak', ... } when an
 * already-reported build reaches more power or torque than before.
 */
export class SightingTracker {
  constructor({ minMs = 2000, gapMs = 1000 } = {}) {
    this.minMs = minMs;
    this.gapMs = gapMs;
    this.cand = null;
  }

  reset() { this.cand = null; }

  feed(p, at) {
    if (!p?.ok || !p.raceOn || !p.car) {
      if (p?.ok && !p.raceOn) this.cand = null;
      return null;
    }
    const key = sightingKey(p.car);
    if (this.cand && (this.cand.key !== key || at - this.cand.lastAt > this.gapMs || at < this.cand.lastAt)) this.cand = null;
    if (!this.cand) this.cand = { key, car: p.car, since: at, lastAt: at, peakHp: 0, peakTorqueNm: 0, reported: false };
    const c = this.cand;
    c.lastAt = at;
    const hp = Math.round(toHp(p.dash.powerW));
    const nm = Math.round(Math.max(0, p.dash.torqueNm ?? 0));
    const grew = hp > c.peakHp || nm > c.peakTorqueNm;
    c.peakHp = Math.max(c.peakHp, hp);
    c.peakTorqueNm = Math.max(c.peakTorqueNm, nm);
    if (!c.reported) {
      if (at - c.since <= this.minMs) return null;
      c.reported = true;
      return { type: 'sighting', key, ...c.car, since: c.since, at, peakHp: c.peakHp, peakTorqueNm: c.peakTorqueNm };
    }
    return grew ? { type: 'peak', key, peakHp: c.peakHp, peakTorqueNm: c.peakTorqueNm } : null;
  }
}

// ---------- the sightings log (data/telemetry.json) ----------

export const SIGHTINGS_CAP = 2000;
export const emptyLog = () => ({ version: 1, sightings: [] });

export function normaliseLog(raw) {
  const sightings = Array.isArray(raw?.sightings) ? raw.sightings.filter((s) => s && typeof s.key === 'string' && Number.isInteger(s.ordinal)) : [];
  return { version: 1, sightings };
}

/**
 * Add a sighting to the log, or update the one with the same build (one row per distinct build:
 * last seen, times seen and the peaks go up). The log keeps the `cap` most recently seen builds.
 */
export function recordSighting(log, s, iso, cap = SIGHTINGS_CAP) {
  let row = log.sightings.find((x) => x.key === s.key);
  if (row) {
    row.lastSeen = iso;
    row.seen = (row.seen ?? 1) + 1;
    row.peakHp = Math.max(row.peakHp ?? 0, s.peakHp);
    row.peakTorqueNm = Math.max(row.peakTorqueNm ?? 0, s.peakTorqueNm);
  } else {
    row = {
      key: s.key, firstSeen: iso, lastSeen: iso, seen: 1,
      ordinal: s.ordinal, carClass: s.carClass, classIndex: s.classIndex, pi: s.pi,
      drivetrain: s.drivetrain, cylinders: s.cylinders, peakHp: s.peakHp, peakTorqueNm: s.peakTorqueNm,
    };
    log.sightings.push(row);
  }
  if (log.sightings.length > cap) {
    log.sightings.sort((a, b) => (a.lastSeen < b.lastSeen ? -1 : a.lastSeen > b.lastSeen ? 1 : 0));
    log.sightings.splice(0, log.sightings.length - cap);
  }
  return row;
}

/** Raise a build's peaks (never lowers them). Returns false when the build isn't in the log. */
export function raisePeaks(log, key, peakHp, peakTorqueNm) {
  const row = log.sightings.find((x) => x.key === key);
  if (!row) return false;
  row.peakHp = Math.max(row.peakHp ?? 0, peakHp);
  row.peakTorqueNm = Math.max(row.peakTorqueNm ?? 0, peakTorqueNm);
  return true;
}

// ---------- car ordinals (data/ordinals.json) ----------

/**
 * Ordinals confirmed from a real capture. Your own links (data/ordinals.json) win over these.
 * 3226 = 2017 Ferrari J50 (FH6 capture, 2 Dec 2026).
 */
export const KNOWN_ORDINALS = Object.freeze({ 3226: '2017 Ferrari J50' });

export const emptyOrdinals = () => ({ version: 1, ordinals: {} });
export function normaliseOrdinals(raw) {
  const out = {};
  for (const [k, v] of Object.entries(raw?.ordinals ?? {})) {
    if (/^\d{1,7}$/.test(k) && v && typeof v.car === 'string' && v.car.length <= 160) out[k] = { car: v.car, linkedAt: typeof v.linkedAt === 'string' ? v.linkedAt : null };
  }
  return { version: 1, ordinals: out };
}

/** The car name for an ordinal: { car, source: 'linked' | 'built-in' } or null. */
export function carForOrdinal(ordinals, ordinal) {
  const mine = ordinals?.ordinals?.[String(ordinal)];
  if (mine) return { car: mine.car, source: 'linked' };
  const known = KNOWN_ORDINALS[ordinal];
  return known ? { car: known, source: 'built-in' } : null;
}

export const isOrdinal = (n) => Number.isInteger(n) && n > 0 && n < 10_000_000;
export const isPort = (n) => Number.isInteger(n) && n >= 1024 && n <= 65535;
export const DEFAULT_TELEMETRY_PORT = 5300;

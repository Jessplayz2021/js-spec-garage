// Builds FH6 "Data Out" packets for tests: 324 bytes, little-endian, the Forza Horizon "Dash"
// layout. Offsets are written out here on purpose (not imported from lib/telemetry.mjs), so the
// tests check the parser against the documented layout rather than against itself.
//
// Defaults are the values decoded from a real FH6 capture on 2 Dec 2026: the 2017 Ferrari J50,
// car ordinal 3226, class 4 (S1), PI 772, drivetrain 1 (RWD), 8 cylinders, standing still.

export function dashPacket({
  raceOn = 1, timestampMs = 0, ordinal = 3226, classIndex = 4, pi = 772, drivetrain = 1, cylinders = 8,
  rpm = 1000, maxRpm = 8000, speed = 0, power = -1.26, torque = -0.01, boost = 0, fuel = 1, distance = 0,
  lap = 0, accel = 0, brake = 0, clutch = 0, handbrake = 0, gear = 1, steer = 0, horizonGroup = 0,
} = {}) {
  const b = Buffer.alloc(324);
  b.writeInt32LE(raceOn, 0);
  b.writeUInt32LE(timestampMs, 4);
  b.writeFloatLE(maxRpm, 8);
  b.writeFloatLE(900, 12);
  b.writeFloatLE(rpm, 16);
  b.writeInt32LE(ordinal, 212);
  b.writeInt32LE(classIndex, 216);
  b.writeInt32LE(pi, 220);
  b.writeInt32LE(drivetrain, 224);
  b.writeInt32LE(cylinders, 228);
  b.writeInt32LE(horizonGroup, 232);
  b.writeFloatLE(speed, 256);
  b.writeFloatLE(power, 260);
  b.writeFloatLE(torque, 264);
  b.writeFloatLE(boost, 284);
  b.writeFloatLE(fuel, 288);
  b.writeFloatLE(distance, 292);
  b.writeUInt16LE(lap, 312);
  b[315] = accel;
  b[316] = brake;
  b[317] = clutch;
  b[318] = handbrake;
  b[319] = gear;
  b.writeInt8(steer, 320);
  return b;
}

export const HP = 745.699872; // watts in one mechanical horsepower

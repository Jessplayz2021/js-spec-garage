// Tests never reach a real app or the internet. Every test file imports this module.
//
// It wraps net.Socket's connect, which every outgoing TCP connection goes through (fetch, http,
// https). A connection to a JS Spec app port (4173-4204: hub, Matsumi, Tune, Garage, ...) on any
// host, or to any host that isn't this PC, is refused before a single packet is sent, recorded,
// and fails this test file when it ends, even if the code under test swallowed the error (for
// example loadBoard quietly falling back to the runs file). Connections to the tests' own local
// fakes (random free ports) and to the dead port 9 go ahead as normal.
//
// This only covers this test process; it changes nothing in the app.
import { after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';

/** Where a test points Matsumi (or anything else) when it must not be reached: nothing listens on port 9. */
export const DEAD_URL = 'http://127.0.0.1:9';
export const REAL_APP_PORTS = Object.freeze({ min: 4173, max: 4204 });
const THIS_PC = new Set([undefined, null, '', '127.0.0.1', 'localhost', '::1', '[::1]']);

// Extra ports to refuse, only for the guard's own self-test (a local fake stands in for a real app).
const alsoRefused = new Set();
export const alsoRefuse = (port) => { alsoRefused.add(Number(port)); };
export const stopRefusing = (port) => { alsoRefused.delete(Number(port)); };

/** Why a connection to { host, port } is refused, or null when it's allowed. */
export function refusedTarget({ host, port } = {}) {
  const p = Number(port);
  if (Number.isInteger(p) && p >= REAL_APP_PORTS.min && p <= REAL_APP_PORTS.max) return 'a real JS Spec app port';
  if (alsoRefused.has(p)) return 'refused for this test';
  if (!THIS_PC.has(host)) return 'not this PC';
  return null;
}

/** Every refused connection in this test file, as "host:port (why)". Must be empty when the file ends. */
export const refusedConnections = [];

// net.connect(...) passes [options, cb] as one array; socket.connect(options | port, host?, cb?) otherwise.
function targetOf(args) {
  let first = args[0];
  if (Array.isArray(first)) first = first[0];
  if (first && typeof first === 'object') return first.path ? null : { host: first.host, port: first.port };
  if (typeof first === 'number' || (typeof first === 'string' && /^\d+$/.test(first))) {
    return { host: typeof args[1] === 'string' ? args[1] : undefined, port: first };
  }
  return null; // a pipe or socket path: never a network app
}

const realConnect = net.Socket.prototype.connect;
if (!realConnect.noRealApps) {
  const guarded = function connect(...args) {
    const target = targetOf(args);
    const why = target && refusedTarget(target);
    if (why) {
      refusedConnections.push(`${target.host ?? 'localhost'}:${target.port} (${why})`);
      const err = Object.assign(new Error(`Test tried to connect to ${target.host ?? 'localhost'}:${target.port} (${why}). Point it at a local fake or ${DEAD_URL}.`), { code: 'ENOREALAPPS' });
      process.nextTick(() => this.destroy(err));
      return this;
    }
    return realConnect.apply(this, args);
  };
  guarded.noRealApps = true;
  net.Socket.prototype.connect = guarded;
}

after(() => {
  assert.deepEqual(refusedConnections, [], 'a test tried to reach a real app or the internet');
});

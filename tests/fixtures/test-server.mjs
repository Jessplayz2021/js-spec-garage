// Garage's server for tests: the app's createServer with safe defaults, so a test that leaves an
// address out can never reach the real Matsumi (4174) or the internet. Tests use this, never
// createServer itself (tests/no-real-apps.test.mjs checks that).
import { DEAD_URL } from './no-real-apps.mjs';
import { createServer } from '../../server.mjs';

/** An fh6Fetch that refuses: the FH6 download only happens in tests that pass their own fake. */
export const refuseFetch = async (url) => {
  throw Object.assign(new Error(`Test tried to download ${url}. Pass a fake fh6Fetch.`), { code: 'ENOREALAPPS' });
};

export function testServer(opts = {}) {
  return createServer({
    ...opts,
    matsumiUrl: opts.matsumiUrl ?? DEAD_URL,
    fh6Fetch: opts.fh6Fetch ?? refuseFetch,
  });
}

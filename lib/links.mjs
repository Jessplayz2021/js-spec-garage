// Links to the other JS Spec apps. Pure, shared with the browser.

const LOCAL = ['127.0.0.1', 'localhost', '[::1]'];

/**
 * A link to another local app (e.g. Tune on http://127.0.0.1:4181), as seen from a page on
 * `pageHostname`. Opened over Tailscale, a loopback address means nothing on the phone, so it
 * becomes the same port on the page's own host, over https (which is how tailscale serve
 * publishes each app). The path, query and hash are kept.
 */
export function localAppHref(href, pageHostname) {
  try {
    const u = new URL(href);
    if (LOCAL.includes(pageHostname) || !LOCAL.includes(u.hostname) || !u.port) return href;
    return `https://${pageHostname}:${u.port}${u.pathname}${u.search}${u.hash}`;
  } catch {
    return href;
  }
}

/** Longest `?car=` value (URI-encoded) a link will carry. */
export const MAX_CAR_PARAM = 2000;
// What can go, in this order, if a car doesn't fit. The numbers Tune works from always stay.
const OPTIONAL = ['name', 'stockFinal', 'use', 'aspiration'];

/**
 * Tune with this car filled in: `<tuneUrl>/?car=<URI-encoded JSON>#tune`, where the JSON is the
 * same input object Garage gives Tune's maths (tuneInputFor in lib/tunebridge.mjs). The value is
 * kept under MAX_CAR_PARAM: a long name is cut first, then optional fields are dropped. With no
 * input, or nothing that fits, it's the plain Tune link.
 */
export function tuneHref(tuneUrl, input) {
  const base = String(tuneUrl ?? '').replace(/\/+$/, '');
  if (!input || typeof input !== 'object') return tuneUrl;
  const car = { ...input };
  if (typeof car.name === 'string' && car.name.length > 80) car.name = car.name.slice(0, 80);
  const encode = () => encodeURIComponent(JSON.stringify(car));
  let value = encode();
  for (const key of OPTIONAL) {
    if (value.length <= MAX_CAR_PARAM) break;
    delete car[key];
    value = encode();
  }
  return value.length <= MAX_CAR_PARAM ? `${base}/?car=${value}#tune` : tuneUrl;
}

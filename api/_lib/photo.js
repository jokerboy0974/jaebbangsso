/**
 * One photo a second, shown and then gone.
 *
 * The Pi posts a JPEG once a second, but only while somebody is watching ("want"). The site keeps
 * exactly one photo: each upload overwrites the one before it, and the store drops it by itself a
 * few seconds after the last upload. Nothing older is kept anywhere on the site.
 *
 * The free plans cannot carry a photo every second all day, so the site counts how long the Pi
 * has been sending today and refuses more once the admin's daily limit is reached.
 */
export const PHOTO_KEY = 'jb:photo';
export const PHOTO_TTL = 3; // seconds the newest photo may stay if no newer one arrives
export const PHOTO_SHARE_MS = 700; // one store read serves every request that arrives within this time

export const WANT_KEY = 'jb:want';
export const WANT_TTL = 8; // seconds the Pi keeps sending after the last viewer request
export const WANT_REFRESH_MS = 3000; // viewers' requests renew the flag at most this often

export const META_KEY = 'jb:latest_meta';
export const META_TTL = 300;
export const META_EVERY_MS = 10_000; // while photos flow, the summary (size, last seen) is rewritten this often

export const POLICY_SHARE_MS = 5000; // how long a handler reuses the settings it just read

export const COUNT_EVERY = 15; // count sending time once per this many photos (one store command, not fifteen)
export const USED_TTL = 2 * 24 * 60 * 60;
export const usedKey = (dateStr) => `jb:sent:${dateStr}`;
/** The daily limit in counting units (one unit = COUNT_EVERY photos = COUNT_EVERY seconds). */
export const limitUnits = (minutes) => Math.floor((Number(minutes) * 60) / COUNT_EVERY);

export function packPhoto(capturedAt, jpeg) {
  return `${Math.floor(Number(capturedAt) || 0)}|${jpeg.toString('base64')}`;
}

export function unpackPhoto(raw) {
  if (typeof raw !== 'string') return null;
  const cut = raw.indexOf('|');
  if (cut < 1) return null;
  const capturedAt = Number(raw.slice(0, cut));
  const jpeg = Buffer.from(raw.slice(cut + 1), 'base64');
  if (!Number.isFinite(capturedAt) || jpeg.length < 4) return null;
  return { capturedAt, jpeg };
}

/** Settings read through a short memory, so a request every second costs one store read per five seconds. */
export function sharedPolicy(getPolicy) {
  let kept = null;
  let at = -Infinity;
  return async (store, env, nowMs) => {
    if (!kept || nowMs - at >= POLICY_SHARE_MS || nowMs < at) {
      kept = await getPolicy(store, env);
      at = nowMs;
    }
    return kept;
  };
}

/** Tell the Pi that somebody is watching. Called on every viewer request, written at most every few seconds. */
export function wantMarker() {
  let at = -Infinity;
  return async (store, nowMs) => {
    if (nowMs - at < WANT_REFRESH_MS && nowMs >= at) return;
    at = nowMs;
    await store.set(WANT_KEY, String(nowMs), { ex: WANT_TTL });
  };
}

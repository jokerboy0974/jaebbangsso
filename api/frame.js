import { getStore } from './_lib/store.js';
import { getPolicy, isOpenNow, sendJson } from './_lib/policy.js';
import { getAdminSession } from './_lib/adminAuth.js';
import { checkViewKey } from './_lib/viewKey.js';
import { PHOTO_KEY, PHOTO_SHARE_MS, sharedPolicy, unpackPhoto, wantMarker } from './_lib/photo.js';

/**
 * The newest photo, and only that one. A viewer's page asks once a second.
 * Asking also tells the Pi that somebody is watching, which is what makes it send photos at all.
 */
export function createFrameHandler(deps = {}) {
  // Kept between requests of one running copy of this function (never longer than a second for a photo).
  const readPolicy = sharedPolicy(getPolicy);
  const markWant = wantMarker();
  let shared = { raw: null, at: -Infinity };

  return async function handler(req, res) {
    const env = deps.env || process.env;
    const store = deps.store || getStore(env);
    const now = deps.now || (() => Date.now());
    const noStore = { 'Cache-Control': 'no-store' };

    if (req.method !== 'GET') {
      return sendJson(res, 405, { ok: false, message: 'Method Not Allowed' }, noStore);
    }

    const secFetchSite = req.headers?.['sec-fetch-site'];
    if (secFetchSite === 'cross-site') {
      return sendJson(res, 403, { ok: false, message: '외부 사이트에서는 이미지를 불러올 수 없습니다.' }, noStore);
    }

    const currentMs = now();
    const parsedUrl = new URL(req.url || '/api/frame', 'https://jaebbangso.local');

    // Only a viewer who was granted watch time (a valid key from /api/watch) gets photos.
    // A logged-in admin may look without one (the crop preview on the admin screen).
    const hasKey = checkViewKey(env, parsedUrl.searchParams.get('k'), currentMs);
    const isAdmin = hasKey ? false : Boolean(await getAdminSession(req, store));
    if (!hasKey && !isAdmin) {
      return sendJson(res, 403, { ok: false, reason: 'no_ticket', message: '시청을 시작한 화면에서만 볼 수 있습니다.' }, noStore);
    }

    const policy = await readPolicy(store, env, currentMs);
    const { open, reason } = isOpenNow(policy, new Date(currentMs));
    if (!open) {
      shared = { raw: null, at: -Infinity };
      return sendJson(res, 503, { ok: false, reason, message: '운영 시간이 아니거나 카메라가 꺼져 있습니다.' }, noStore);
    }

    await markWant(store, currentMs);

    if (currentMs - shared.at >= PHOTO_SHARE_MS || currentMs < shared.at) {
      shared = { raw: await store.get(PHOTO_KEY), at: currentMs };
    }
    const photo = unpackPhoto(shared.raw);
    if (!photo) {
      return sendJson(res, 404, { ok: false, reason: 'no_photo', message: '아직 사진이 도착하지 않았습니다.' }, noStore);
    }

    res.statusCode = 200;
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Content-Length', String(photo.jpeg.length));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Captured-At', String(photo.capturedAt));
    res.setHeader(
      'Cache-Control',
      // Browsers keep nothing. The CDN may hand the same photo to everybody for one second, then drops it.
      hasKey ? 'public, max-age=0, s-maxage=1' : 'private, no-store'
    );
    res.end(photo.jpeg);
  };
}

export default createFrameHandler();

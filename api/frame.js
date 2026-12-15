import { getStore } from './_lib/store.js';
import { getPolicy, isOpenNow, sendJson } from './_lib/policy.js';
import { getAdminSession } from './_lib/adminAuth.js';
import { checkViewKey } from './_lib/viewKey.js';

export function createFrameHandler(deps = {}) {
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

    const parsedUrl = new URL(req.url || '/api/frame', 'https://jaebbangso.local');
    const versionParam = parsedUrl.searchParams.get('v');

    // Only a viewer who was granted watch time (a valid key from /api/watch) gets pictures.
    // A logged-in admin may look without one (the crop preview on the admin screen).
    const hasKey = checkViewKey(env, parsedUrl.searchParams.get('k'), now());
    const isAdmin = hasKey ? false : Boolean(await getAdminSession(req, store));
    if (!hasKey && !isAdmin) {
      return sendJson(res, 403, { ok: false, reason: 'no_ticket', message: '시청을 시작한 화면에서만 볼 수 있습니다.' }, noStore);
    }

    const policy = await getPolicy(store, env);
    const { open, reason } = isOpenNow(policy, new Date(now()));
    if (!open && !isAdmin) {
      return sendJson(res, 503, { ok: false, reason, message: '운영 시간이 아니거나 카메라가 꺼져 있습니다.' }, noStore);
    }

    let seq = null;
    if (versionParam !== null) {
      if (!/^[1-9]\d*$/.test(versionParam)) {
        return sendJson(res, 400, { ok: false, message: '유효하지 않은 프레임 번호입니다.' }, noStore);
      }
      seq = Number(versionParam);
    } else if (isAdmin) {
      const rawMeta = await store.get('jb:latest_meta');
      if (rawMeta) {
        try {
          seq = JSON.parse(rawMeta).seq;
        } catch {
          seq = null;
        }
      }
    } else {
      return sendJson(res, 400, { ok: false, message: '프레임 번호가 필요합니다.' }, noStore);
    }

    if (!seq) {
      return sendJson(res, 404, { ok: false, message: '아직 수신된 카메라 화면이 없습니다.' }, noStore);
    }

    const base64Frame = await store.get(`jb:frame:${seq}`);
    if (!base64Frame) {
      return sendJson(res, 404, { ok: false, message: '해당 프레임이 만료되었거나 존재하지 않습니다.' }, noStore);
    }

    const jpegBuffer = Buffer.from(base64Frame, 'base64');
    res.statusCode = 200;
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Content-Length', String(jpegBuffer.length));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Seq', String(seq));
    res.setHeader(
      'Cache-Control',
      // With a key the address is the same for every viewer in that minute, so the CDN may share it.
      hasKey ? 'public, max-age=60, s-maxage=120, immutable' : 'private, no-store'
    );
    res.end(jpegBuffer);
  };
}

export default createFrameHandler();

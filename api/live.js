import { getStore } from './_lib/store.js';
import { getBroadcast, getPolicy, sendJson } from './_lib/policy.js';
import { getAdminSession } from './_lib/adminAuth.js';
import {
  LIVE_META_KEY,
  LIVE_WANT_KEY,
  LIVE_WANT_TTL,
  liveInitKey,
  liveNumber,
  liveSegmentKey,
} from './_lib/live.js';

/**
 * GET /api/live                (logged-in admin only: this is a prototype preview)
 *   ?meta=1              -> what the Pi is sending now; also tells the Pi that somebody is watching
 *   ?e=<epoch>&init=1    -> MP4 header of that encoding run
 *   ?e=<epoch>&n=<n>     -> piece n
 * Only numbers are accepted; there is no way to name another source.
 */
export function createLiveHandler(deps = {}) {
  return async function handler(req, res) {
    const env = deps.env || process.env;
    const store = deps.store || getStore(env);
    const now = deps.now || (() => Date.now());
    const noStore = { 'Cache-Control': 'no-store' };

    if (req.method !== 'GET') {
      return sendJson(res, 405, { ok: false, message: 'Method Not Allowed' }, noStore);
    }
    const session = await getAdminSession(req, store);
    if (!session) {
      return sendJson(res, 401, { ok: false, message: '관리자 로그인이 필요합니다.' }, noStore);
    }

    const query = new URL(req.url || '/api/live', 'https://jaebbangso.local').searchParams;
    if (query.get('meta') === '1') {
      const enabled = Boolean(getBroadcast(await getPolicy(store, env)).video);
      let meta = null;
      if (enabled) {
        await store.set(LIVE_WANT_KEY, '1', { ex: LIVE_WANT_TTL });
        try {
          meta = JSON.parse((await store.get(LIVE_META_KEY)) || 'null');
        } catch {
          meta = null;
        }
      }
      const ageMs = meta ? Math.max(0, now() - (Number(meta.at) || 0)) : null;
      return sendJson(res, 200, { ok: true, enabled, live: meta, ageMs }, noStore);
    }

    const epoch = liveNumber(query.get('e'));
    const isInit = query.get('init') === '1';
    const n = isInit ? 0 : liveNumber(query.get('n'), 10_000_000);
    if (epoch === null || n === null) {
      return sendJson(res, 400, { ok: false, message: '조각 번호가 올바르지 않습니다.' }, noStore);
    }
    const stored = await store.get(isInit ? liveInitKey(epoch) : liveSegmentKey(epoch, n));
    if (!stored) {
      return sendJson(res, 404, { ok: false, message: '조각이 없거나 지워졌습니다.' }, noStore);
    }
    const body = Buffer.from(stored, 'base64');
    res.statusCode = 200;
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Content-Length', String(body.length));
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(body);
    return undefined;
  };
}

export default createLiveHandler();

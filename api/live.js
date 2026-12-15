import { getStore } from './_lib/store.js';
import { getBroadcast, getPolicy, isOpenNow, sendJson } from './_lib/policy.js';
import { getAdminSession } from './_lib/adminAuth.js';
import { PIECE_BLOCK, checkPieceKey, checkViewKey, makePieceKey } from './_lib/viewKey.js';
import {
  LIVE_META_KEY,
  LIVE_WANT_KEY,
  LIVE_WANT_TTL,
  liveInitKey,
  liveNumber,
  liveSegmentKey,
} from './_lib/live.js';

/**
 * GET /api/live        (a viewer with a valid key from /api/watch as &k=..., or a logged-in admin)
 *   ?meta=1              -> what the Pi is sending now; also tells the Pi that somebody is watching.
 *                           A viewer also gets the keys of the pieces (`keys`).
 *   ?e=<epoch>&init=1    -> MP4 header of that encoding run   (viewer: &k=<keys.init>)
 *   ?e=<epoch>&n=<n>     -> piece n                           (viewer: &k=<key of that piece's block>)
 * Only numbers (and keys) are accepted; there is no way to name another source.
 * A piece has one address for all viewers, so the CDN shares one copy between them and the
 * store is read once per piece, not once per viewer.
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
    const query = new URL(req.url || '/api/live', 'https://jaebbangso.local').searchParams;
    const denied = () => sendJson(res, 401, { ok: false, message: '시청을 시작한 화면이나 관리자 로그인이 필요합니다.' }, noStore);
    const shared = { 'Cache-Control': 'public, s-maxage=2, stale-while-revalidate=1' };

    if (query.get('meta') === '1') {
      const hasKey = checkViewKey(env, query.get('k'), now());
      if (!hasKey && !(await getAdminSession(req, store))) return denied();
      const policy = await getPolicy(store, env);
      const enabled = Boolean(getBroadcast(policy).video) && (isOpenNow(policy, new Date(now())).open || !hasKey);
      let meta = null;
      if (enabled) {
        await store.set(LIVE_WANT_KEY, '1', { ex: LIVE_WANT_TTL });
        try {
          meta = JSON.parse((await store.get(LIVE_META_KEY)) || 'null');
        } catch {
          meta = null;
        }
      }
      const over = Boolean(meta && meta.over);          // today's video allowance is used up
      if (over) meta = null;
      const ageMs = meta ? Math.max(0, now() - (Number(meta.at) || 0)) : null;
      if (!hasKey) return sendJson(res, 200, { ok: true, enabled, over, live: meta, ageMs }, noStore);
      let keys = null;
      if (meta) {
        const block = Math.floor(meta.seq / PIECE_BLOCK);
        keys = {
          init: makePieceKey(env, meta.epoch, 'init'),
          block,
          piece: makePieceKey(env, meta.epoch, block),
          previous: block > 0 ? makePieceKey(env, meta.epoch, block - 1) : '',
        };
      }
      return sendJson(res, 200, { ok: true, enabled, over, live: meta, ageMs, keys }, shared);
    }

    const epoch = liveNumber(query.get('e'));
    const isInit = query.get('init') === '1';
    const n = isInit ? 0 : liveNumber(query.get('n'), 10_000_000);
    if (epoch === null || n === null) {
      return sendJson(res, 400, { ok: false, message: '조각 번호가 올바르지 않습니다.' }, noStore);
    }
    const hasKey = checkPieceKey(env, query.get('k'), epoch, isInit ? 'init' : Math.floor(n / PIECE_BLOCK));
    if (!hasKey && !(await getAdminSession(req, store))) return denied();
    const stored = await store.get(isInit ? liveInitKey(epoch) : liveSegmentKey(epoch, n));
    if (!stored) {
      return sendJson(res, 404, { ok: false, message: '조각이 없거나 지워졌습니다.' }, noStore);
    }
    const body = Buffer.from(stored, 'base64');
    res.statusCode = 200;
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Content-Length', String(body.length));
    res.setHeader('Cache-Control', hasKey ? 'public, max-age=30, s-maxage=30, immutable' : 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(body);
    return undefined;
  };
}

export default createLiveHandler();

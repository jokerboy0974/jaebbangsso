import { getStore } from '../_lib/store.js';
import { getBroadcast, getKstParts, getPolicy, readRawBody, safeEqual, sendJson } from '../_lib/policy.js';
import {
  LIVE_COUNT_EVERY,
  LIVE_INIT_TTL,
  LIVE_MAX_BYTES,
  LIVE_META_KEY,
  LIVE_META_TTL,
  LIVE_SEGMENT_TTL,
  LIVE_USED_TTL,
  LIVE_WANT_KEY,
  firstBoxType,
  liveInitKey,
  liveNumber,
  liveSegmentKey,
  liveUsedKey,
} from '../_lib/live.js';

const CODEC_RE = /^avc1\.[0-9a-f]{6}$/;

/**
 * POST /api/device/segment            (Pi only, Bearer device token)
 *   ?poll=1              -> { want }           is anybody asking for video right now?
 *   ?e=<epoch>&init=1    -> store the MP4 header (ftyp+moov) of an encoding run
 *   ?e=<epoch>&n=<n>     -> store piece n (moof+mdat) of that run
 * Every answer carries `want`, so the Pi learns when to stop without asking again.
 */
export function createDeviceSegmentHandler(deps = {}) {
  return async function handler(req, res) {
    const env = deps.env || process.env;
    const store = deps.store || getStore(env);
    const now = deps.now || (() => Date.now());
    const noStore = { 'Cache-Control': 'no-store' };

    if (req.method !== 'POST') {
      return sendJson(res, 405, { ok: false, message: 'Method Not Allowed' }, noStore);
    }
    const expectedToken = env.BREAD_DEVICE_TOKEN || '';
    const auth = req.headers?.authorization || '';
    const providedToken = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (!expectedToken || !safeEqual(providedToken, expectedToken)) {
      return sendJson(res, 403, { ok: false, message: '유효한 장치 토큰이 필요합니다.' }, noStore);
    }

    const query = new URL(req.url || '/api/device/segment', 'https://jaebbangso.local').searchParams;
    // Today's video allowance, read only when it matters (somebody is asking / every few pieces).
    const usedKey = liveUsedKey(getKstParts(new Date(now())).dateStr);
    const limitUnits = async () => {
      const minutes = getBroadcast(await getPolicy(store, env)).videoDailyMinutes;
      return Math.floor((minutes * 60) / (LIVE_COUNT_EVERY * 2));      // one unit = LIVE_COUNT_EVERY pieces of 2 s
    };
    const sayOver = async () => {
      // Pages read this and go back to still pictures instead of waiting for video.
      await store.set(LIVE_META_KEY, JSON.stringify({ over: true, at: now() }), { ex: LIVE_META_TTL });
      return sendJson(res, 200, { ok: true, want: false, over: true }, noStore);
    };

    if (query.get('poll') === '1') {
      if (!(await store.get(LIVE_WANT_KEY))) return sendJson(res, 200, { ok: true, want: false }, noStore);
      const used = Number(await store.get(usedKey)) || 0;
      if (used >= (await limitUnits())) return sayOver();
      return sendJson(res, 200, { ok: true, want: true }, noStore);
    }

    const epoch = liveNumber(query.get('e'));
    const isInit = query.get('init') === '1';
    const n = isInit ? 0 : liveNumber(query.get('n'), 10_000_000);
    if (epoch === null || n === null) {
      return sendJson(res, 400, { ok: false, message: '조각 번호가 올바르지 않습니다.' }, noStore);
    }

    let body;
    try {
      body = await readRawBody(req, LIVE_MAX_BYTES);
    } catch (error) {
      return sendJson(res, error.statusCode || 413, { ok: false, message: '조각이 너무 큽니다.' }, noStore);
    }
    if (body.length > LIVE_MAX_BYTES || firstBoxType(body) !== (isInit ? 'ftyp' : 'moof')) {
      return sendJson(res, 400, { ok: false, message: '유효한 영상 조각이 아닙니다.' }, noStore);
    }

    if (isInit) {
      await store.set(liveInitKey(epoch), body.toString('base64'), { ex: LIVE_INIT_TTL });
    } else {
      const codec = String(req.headers?.['x-codec'] || '');
      const number = (name, max) => {
        const value = Number(req.headers?.[name]);
        return Number.isFinite(value) && value > 0 && value <= max ? value : 0;
      };
      const meta = {
        epoch,
        seq: n,
        codec: CODEC_RE.test(codec) ? codec : '',
        width: number('x-frame-width', 4096),
        height: number('x-frame-height', 4096),
        fps: number('x-fps', 60),
        segSeconds: number('x-seg-seconds', 10),
        bytes: body.length,
        at: now(),
      };
      await store.set(liveSegmentKey(epoch, n), body.toString('base64'), { ex: LIVE_SEGMENT_TTL });
      if (n % LIVE_COUNT_EVERY === LIVE_COUNT_EVERY - 1) {
        const used = await store.incr(usedKey);
        if (used === 1) await store.expire(usedKey, LIVE_USED_TTL);
        if (used >= (await limitUnits())) return sayOver();
      }
      await store.set(LIVE_META_KEY, JSON.stringify(meta), { ex: LIVE_META_TTL });
    }
    return sendJson(res, 200, { ok: true, want: Boolean(await store.get(LIVE_WANT_KEY)) }, noStore);
  };
}

export default createDeviceSegmentHandler();

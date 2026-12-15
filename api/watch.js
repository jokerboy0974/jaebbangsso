import { randomBytes } from 'node:crypto';
import { getStore } from './_lib/store.js';
import {
  formatViewerCookie,
  getKstParts,
  getPolicy,
  hashViewerId,
  isOpenNow,
  isSameOrigin,
  parseCookies,
  readRawBody,
  sendJson,
} from './_lib/policy.js';
import { MIN_GRANT_SECONDS, dailyLeft, describe, saveSession, settleViewer, viewerKeys } from './_lib/watchSession.js';
import { checkAccess, validCoords } from './_lib/access.js';
import { makeViewKey } from './_lib/viewKey.js';
import { getBroadcast } from './_lib/policy.js';
import { WANT_KEY, WANT_TTL, limitUnits, usedKey } from './_lib/photo.js';

export function createWatchHandler(deps = {}) {
  return async function handler(req, res) {
    const env = deps.env || process.env;
    const store = deps.store || getStore(env);
    const now = deps.now || (() => Date.now());
    const noStore = { 'Cache-Control': 'no-store' };

    if (req.method !== 'POST') {
      return sendJson(res, 405, { ok: false, message: 'Method Not Allowed' }, noStore);
    }
    if (!isSameOrigin(req, env.SITE_ORIGIN)) {
      return sendJson(res, 403, { ok: false, reason: 'forbidden_origin', message: '허용되지 않은 요청 출처입니다.' }, noStore);
    }

    let rawBody;
    try {
      rawBody = await readRawBody(req, 1024);
    } catch {
      return sendJson(res, 400, { ok: false, message: '잘못된 요청 본문입니다.' }, noStore);
    }
    // The body is empty, or a position (numbers only) for the school-only check.
    // A client can never name a camera, an address or a watch setting.
    const textBody = rawBody.toString('utf8').trim();
    let coords = null;
    if (textBody.length > 0) {
      try {
        const parsed = JSON.parse(textBody);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('shape');
        const keys = Object.keys(parsed);
        if (keys.length > 0) {
          const onlyPosition = keys.every((key) => key === 'lat' || key === 'lng' || key === 'accuracy')
            && keys.every((key) => typeof parsed[key] === 'number' && Number.isFinite(parsed[key]));
          if (!onlyPosition || !validCoords(parsed)) {
            return sendJson(res, 400, { ok: false, message: '클라이언트는 시청 설정이나 주소를 지정할 수 없습니다.' }, noStore);
          }
          coords = { lat: parsed.lat, lng: parsed.lng, accuracy: parsed.accuracy };
        }
      } catch {
        return sendJson(res, 400, { ok: false, message: '올바른 빈 JSON 요청만 허용됩니다.' }, noStore);
      }
    }

    const currentMs = now();
    const policy = await getPolicy(store, env);
    const { open, reason } = isOpenNow(policy, new Date(currentMs));
    if (!open) {
      const msg = reason === 'camera_off' ? '카메라가 현재 꺼져 있어요.'
        : reason === 'in_class' ? '수업 시간에는 카메라를 꺼 두어요.' : '지금은 재빵소 운영 시간이 아니에요.';
      return sendJson(res, 403, { ok: false, reason, message: msg }, noStore);
    }

    // School only (when the admin turned it on). The position is compared here and not kept.
    const access = checkAccess(policy, req, coords);
    if (!access.ok) {
      return sendJson(
        res,
        403,
        { ok: false, reason: 'outside', needLocation: Boolean(access.needLocation), message: '학교 안에서만 볼 수 있어요.' },
        noStore
      );
    }

    const { dateStr } = getKstParts(new Date(currentMs));

    // The Pi may send photos for a limited time a day. Once that is used up nobody can start watching.
    const sentUnits = Number(await store.get(usedKey(dateStr))) || 0;
    if (sentUnits >= limitUnits(getBroadcast(policy).dailyMinutes)) {
      return sendJson(
        res,
        429,
        { ok: false, reason: 'quota', message: '오늘 카메라를 보여 줄 수 있는 시간을 모두 썼어요. 내일 다시 볼 수 있어요.' },
        noStore
      );
    }

    const cookies = parseCookies(req.headers?.cookie);
    let viewerId = cookies.jb_vid;
    const extraHeaders = { ...noStore };
    if (!viewerId || viewerId.length < 16) {
      viewerId = randomBytes(24).toString('hex');
      const isHttps = req.headers?.['x-forwarded-proto'] === 'https' || Boolean(env.SITE_ORIGIN?.startsWith('https://'));
      extraHeaders['Set-Cookie'] = formatViewerCookie(viewerId, isHttps);
    }

    const viewerHash = hashViewerId(viewerId, env.WATCH_TOKEN_SECRET);
    const keys = viewerKeys(viewerHash, dateStr);

    // Charge what was watched since the last request; close the session if it ran out.
    const viewer = await settleViewer(store, keys, policy, currentMs);
    let session = viewer.session;

    if (session) {
      // 1) An unfinished session: keep it running, or resume it if it was paused.
      //    Time did not pass while it was paused.
      if (session.runningSince === null) {
        session = { ...session, runningSince: currentMs, idleSince: null };
        await saveSession(store, keys, session);
      }
    } else {
      // 2) Check cooldown after the previous watch ended.
      if (viewer.cooldownUntil > currentMs) {
        const retryAfterSeconds = Math.max(1, Math.ceil((viewer.cooldownUntil - currentMs) / 1000));
        return sendJson(
          res,
          429,
          {
            ok: false,
            reason: 'cooldown',
            retryAfterSeconds,
            remainingDailySeconds: Math.round(dailyLeft(policy, viewer.usedSeconds) * 10) / 10,
            message: `잠시 쉬는 중이에요. ${retryAfterSeconds}초 뒤에 다시 볼 수 있어요.`,
          },
          extraHeaders
        );
      }

      // 3) Check anonymous cookie daily budget. Only time actually watched is counted.
      const left = dailyLeft(policy, viewer.usedSeconds);
      if (left < MIN_GRANT_SECONDS) {
        return sendJson(
          res,
          429,
          {
            ok: false,
            reason: 'daily_limit',
            remainingDailySeconds: 0,
            message: '오늘 볼 수 있는 시간을 모두 사용했어요. 내일 다시 이용해 주세요.',
          },
          extraHeaders
        );
      }

      const grantedSeconds = Math.min(policy.watchSeconds, left);
      session = { grantedSeconds, remainingMs: Math.round(grantedSeconds * 1000), runningSince: currentMs, idleSince: null };
      await saveSession(store, keys, session);
    }

    // Somebody is watching: the Pi starts sending a photo a second within a few seconds.
    await store.set(WANT_KEY, String(currentMs), { ex: WANT_TTL });

    return sendJson(
      res,
      200,
      {
        ok: true,
        ...describe(session, policy, viewer.usedSeconds, currentMs),
        // Needed to fetch photos; valid for two to three minutes.
        viewKey: makeViewKey(env, currentMs),
      },
      extraHeaders
    );
  };
}

export default createWatchHandler();

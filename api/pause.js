import { getStore } from './_lib/store.js';
import { getKstParts, getPolicy, hashViewerId, isSameOrigin, parseCookies, sendJson } from './_lib/policy.js';
import { describe, saveSession, settleViewer, viewerKeys } from './_lib/watchSession.js';

/**
 * POST /api/pause — the viewer stopped watching (pause button, tab hidden, camera lost).
 * The session keeps its remaining time; the clock starts again on the next POST /api/watch.
 * The request body is ignored: a client cannot set amounts or addresses here.
 */
export function createPauseHandler(deps = {}) {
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

    const currentMs = now();
    const policy = await getPolicy(store, env);
    const viewerId = parseCookies(req.headers?.cookie).jb_vid;
    if (!viewerId || viewerId.length < 16) {
      return sendJson(res, 200, { ok: true, ...describe(null, policy, 0, currentMs), paused: false, known: false }, noStore);
    }

    const viewerHash = hashViewerId(viewerId, env.WATCH_TOKEN_SECRET);
    const { dateStr } = getKstParts(new Date(currentMs));
    const keys = viewerKeys(viewerHash, dateStr);

    const viewer = await settleViewer(store, keys, policy, currentMs);
    let session = viewer.session;
    if (session && session.runningSince !== null) {
      session = { ...session, runningSince: null, idleSince: currentMs };
      await saveSession(store, keys, session);
    }

    return sendJson(
      res,
      200,
      {
        ok: true,
        ...describe(session, policy, viewer.usedSeconds, currentMs),
        retryAfterSeconds: session ? 0 : Math.max(0, Math.ceil((viewer.cooldownUntil - currentMs) / 1000)),
      },
      noStore
    );
  };
}

export default createPauseHandler();

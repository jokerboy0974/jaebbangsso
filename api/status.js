import { getStore } from './_lib/store.js';
import { SETTINGS_KEY, getBroadcast, isOpenNow, nextChangeAt, policyFromRaw, sendJson } from './_lib/policy.js';
import { getAccess } from './_lib/access.js';
import { META_KEY, STANDBY_KEY, deviceSeen } from './_lib/photo.js';

export function createStatusHandler(deps = {}) {
  return async function handler(req, res) {
    const env = deps.env || process.env;
    const store = deps.store || getStore(env);
    const now = deps.now || (() => Date.now());

    if (req.method !== 'GET') {
      return sendJson(res, 405, { ok: false, message: 'Method Not Allowed' }, { 'Cache-Control': 'no-store' });
    }

    const currentMs = now();
    // One store command for everything this answer needs.
    const [rawSettings, rawMeta, rawStandby] = await store.mget([SETTINGS_KEY, META_KEY, STANDBY_KEY]);
    const policy = policyFromRaw(rawSettings, env);
    const { open, reason } = isOpenNow(policy, new Date(currentMs));

    const { meta, lastSeenAt, stale } = deviceSeen(rawMeta, rawStandby, policy.staleSeconds, currentMs);
    const capturedAt = meta?.capturedAt || null;
    const ageSeconds = lastSeenAt ? Math.max(0, Math.floor((currentMs - lastSeenAt) / 1000)) : null;

    return sendJson(
      res,
      200,
      {
        ok: true,
        open,
        cameraEnabled: policy.cameraEnabled,
        reason,
        hasFrame: Boolean(meta?.seq),
        frameSeq: meta?.seq || 0,
        capturedAt,
        lastSeenAt,
        ageSeconds,
        stale,
        width: meta?.width || 0,
        height: meta?.height || 0,
        sample: Boolean(meta?.sample),
        inventory: meta?.inventory || null,
        policy: {
          opens: policy.opens,
          closes: policy.closes,
          weekdays: policy.weekdays,
          watchSeconds: policy.watchSeconds,
          dailySeconds: policy.dailySeconds,
          cooldownSeconds: policy.cooldownSeconds,
          staleSeconds: policy.staleSeconds,
          pollIntervalMs: policy.pollIntervalMs,
        },
        // What the Pi should apply to its uploads. No addresses, no credentials.
        broadcast: getBroadcast(policy),
        // When the site opens or closes next by the clock (ms), and the server's own time, so the Pi
        // can switch its camera at that minute and the page can say when the window opens again.
        serverNow: currentMs,
        nextChangeAt: nextChangeAt(policy, new Date(currentMs)),
        // Whether watching is limited to the school; the registered addresses themselves are not sent.
        access: { mode: getAccess(policy).mode },
      },
      {
        // Photos carry the live picture now; this answer only says open or closed, so it may be a little older.
        'Cache-Control': 'public, s-maxage=4, stale-while-revalidate=4',
      }
    );
  };
}

export default createStatusHandler();

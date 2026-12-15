/**
 * Watch-time accounting per anonymous viewer.
 *
 * Time is charged only while the viewer is actually watching. A paused session keeps its
 * remaining time (the same rule as the school-LAN booth server). Nothing here trusts the
 * client for amounts: the client can only say "start/resume" or "pause".
 */

export const MIN_GRANT_SECONDS = 5; // do not open a new session for less than this
export const IDLE_EXPIRE_SECONDS = 600; // a session left paused this long is over
const SESSION_TTL_SECONDS = 3600;

export function viewerKeys(viewerHash, dateStr) {
  return {
    session: `jb:viewer:${viewerHash}:session`,
    cooldown: `jb:viewer:${viewerHash}:cooldown`,
    daily: `jb:viewer:${viewerHash}:daily:${dateStr}`,
  };
}

function parseSession(raw) {
  if (!raw) return null;
  try {
    const session = JSON.parse(raw);
    const valid =
      session &&
      Number.isFinite(session.grantedSeconds) &&
      Number.isFinite(session.remainingMs) &&
      session.remainingMs > 0 &&
      (session.runningSince === null || Number.isFinite(session.runningSince)) &&
      (session.idleSince === null || Number.isFinite(session.idleSince));
    return valid ? session : null;
  } catch {
    return null;
  }
}

/**
 * Bring the viewer's record up to `nowMs`: charge the time watched since the last request,
 * and close the session if it ran out or stayed paused too long.
 * Returns { session, usedSeconds, cooldownUntil }. `session` still has to be saved by the
 * caller if the caller changes it.
 */
export async function settleViewer(store, keys, policy, nowMs) {
  let usedSeconds = Number(await store.get(keys.daily)) || 0;
  let cooldownUntil = Number(await store.get(keys.cooldown)) || 0;
  let session = parseSession(await store.get(keys.session));
  let endedAt = null;

  if (session) {
    if (session.runningSince !== null) {
      const elapsed = Math.min(Math.max(0, nowMs - session.runningSince), session.remainingMs);
      if (elapsed > 0) {
        usedSeconds += elapsed / 1000;
        await store.set(keys.daily, usedSeconds.toFixed(3), { ex: 86400 });
      }
      if (session.remainingMs - elapsed <= 1) {
        endedAt = session.runningSince + elapsed;
        session = null;
      } else {
        session = { ...session, remainingMs: session.remainingMs - elapsed, runningSince: nowMs };
        await saveSession(store, keys, session);
      }
    } else if (nowMs - (session.idleSince || 0) >= IDLE_EXPIRE_SECONDS * 1000) {
      endedAt = (session.idleSince || 0) + IDLE_EXPIRE_SECONDS * 1000;
      session = null;
    }
  }

  if (endedAt !== null) {
    await store.del(keys.session);
    cooldownUntil = endedAt + policy.cooldownSeconds * 1000;
    if (cooldownUntil > nowMs) {
      await store.set(keys.cooldown, String(cooldownUntil), { ex: Math.ceil((cooldownUntil - nowMs) / 1000) });
    }
  }

  return { session, usedSeconds, cooldownUntil };
}

export async function saveSession(store, keys, session) {
  await store.set(keys.session, JSON.stringify(session), { ex: SESSION_TTL_SECONDS });
}

export function dailyLeft(policy, usedSeconds) {
  return Math.max(0, policy.dailySeconds - usedSeconds);
}

const round1 = (value) => Math.round(value * 10) / 10;

/** The numbers a client needs to draw its timer. */
export function describe(session, policy, usedSeconds, nowMs) {
  return {
    expiresAt: session ? nowMs + session.remainingMs : nowMs,
    remainingSeconds: session ? round1(session.remainingMs / 1000) : 0,
    grantedSeconds: session ? session.grantedSeconds : 0,
    paused: Boolean(session && session.runningSince === null),
    remainingDailySeconds: round1(dailyLeft(policy, usedSeconds)),
    cooldownSeconds: policy.cooldownSeconds,
    pollIntervalMs: policy.pollIntervalMs,
  };
}

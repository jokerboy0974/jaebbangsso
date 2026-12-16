import { getStore } from '../_lib/store.js';
import { getBroadcast, getKstParts, getPolicy, isOpenNow, readRawBody, safeEqual, sendJson } from '../_lib/policy.js';
import {
  COUNT_EVERY,
  META_EVERY_MS,
  META_KEY,
  META_TTL,
  PHOTO_KEY,
  PHOTO_TTL,
  STANDBY_KEY,
  STANDBY_TTL_SECONDS,
  USED_TTL,
  WANT_KEY,
  limitUnits,
  packPhoto,
  sharedPolicy,
  usedKey,
} from '../_lib/photo.js';

const MAX_FRAME_BYTES = 512 * 1024;
const MAX_INVENTORY_HEADER = 8192;

export function parseInventoryHeader(rawHeader) {
  if (!rawHeader || typeof rawHeader !== 'string' || rawHeader.length > MAX_INVENTORY_HEADER) {
    return null;
  }
  try {
    const decoded = Buffer.from(rawHeader.trim(), 'base64').toString('utf8');
    const data = JSON.parse(decoded);
    if (!data || typeof data !== 'object' || typeof data.available !== 'boolean' || !Array.isArray(data.rows)) {
      return null;
    }
    const rows = data.rows.slice(0, 10).map((row) => ({
      floor: Number(row.floor) || 0,
      slots: Array.isArray(row.slots)
        ? row.slots.slice(0, 12).map((slot) => ({
            id: String(slot.id || '').slice(0, 8),
            occupied: Boolean(slot.occupied),
          }))
        : [],
    }));
    const filledCount = rows.reduce((sum, r) => sum + r.slots.filter((s) => s.occupied).length, 0);
    const totalSlots = rows.reduce((sum, r) => sum + r.slots.length, 0);
    return {
      available: filledCount > 0,
      filledCount,
      totalSlots,
      rows,
    };
  } catch {
    return null;
  }
}

export function createDeviceFrameHandler(deps = {}) {
  // Kept between requests of one running copy of this function. Losing it only costs a few extra store commands.
  const readPolicy = sharedPolicy(getPolicy);
  const state = { count: 0, overDate: null, metaAt: -Infinity, metaSig: '', meta: null, standby: false };

  return async function handler(req, res) {
    const env = deps.env || process.env;
    const store = deps.store || getStore(env);
    const now = deps.now || (() => Date.now());
    const noStore = { 'Cache-Control': 'no-store' };

    if (req.method !== 'POST' && req.method !== 'GET') {
      return sendJson(res, 405, { ok: false, message: 'Method Not Allowed' }, noStore);
    }

    const expectedToken = env.BREAD_DEVICE_TOKEN || '';
    const auth = req.headers?.authorization || '';
    const providedToken = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (!expectedToken || !safeEqual(providedToken, expectedToken)) {
      return sendJson(res, 403, { ok: false, message: '유효한 장치 토큰이 필요합니다.' }, noStore);
    }

    if (req.method === 'GET') {
      // The Pi asks every few seconds whether anybody is watching. One store read.
      return sendJson(res, 200, { ok: true, want: Boolean(await store.get(WANT_KEY)) }, noStore);
    }

    const parsedUrl = new URL(req.url || '/api/device/frame', 'https://jaebbangso.local');
    const isHeartbeat = parsedUrl.searchParams.get('heartbeat') === '1';
    const currentMs = now();
    const capturedAtHeader = Number(req.headers?.['x-captured-at']);
    const capturedAt = Number.isFinite(capturedAtHeader) && capturedAtHeader > 0 ? capturedAtHeader : currentMs;
    const inventory = parseInventoryHeader(req.headers?.['x-bread-inventory']);
    // Which revision of the admin's broadcast settings the Pi is running with (0: none yet).
    const appliedHeader = Number(req.headers?.['x-broadcast-applied']);
    const broadcastApplied = Number.isSafeInteger(appliedHeader) && appliedHeader >= 0 ? appliedHeader : null;

    if (isHeartbeat && String(req.headers?.['x-camera'] || '') === 'off') {
      // The site is closed, so the Pi keeps its camera device off and only says it is waiting.
      // Whatever photo was left goes now, not three seconds from now.
      await store.set(STANDBY_KEY, String(currentMs), { ex: STANDBY_TTL_SECONDS });
      // Only on the first waiting note; after that there is nothing left to remove.
      if (!state.standby) await store.del(PHOTO_KEY);
      state.standby = true;
      return sendJson(res, 200, { ok: true, heartbeat: true, standby: true }, noStore);
    }

    if (isHeartbeat) {
      // Nobody is watching, so no photo comes; the Pi only says it is alive and ready.
      // The summary is remembered between beats, so a beat is one store command; it is read
      // from the store only when this copy of the function has just started.
      state.standby = false;
      let meta = state.meta;
      if (!meta) {
        try {
          meta = JSON.parse((await store.get(META_KEY)) || 'null');
        } catch {
          meta = null;
        }
      }
      if (!meta || typeof meta !== 'object') {
        meta = { seq: 0, capturedAt: null, width: 0, height: 0, sample: false, bytes: 0, inventory: null, broadcastApplied: null };
      }
      meta.lastSeenAt = currentMs;
      if (inventory) meta.inventory = inventory;
      if (broadcastApplied !== null) meta.broadcastApplied = broadcastApplied;
      await store.set(META_KEY, JSON.stringify(meta), { ex: META_TTL });
      state.meta = meta;
      state.metaAt = -Infinity;
      return sendJson(res, 200, { ok: true, heartbeat: true }, noStore);
    }

    let body;
    try {
      body = await readRawBody(req, MAX_FRAME_BYTES);
    } catch (error) {
      return sendJson(res, error.statusCode || 413, { ok: false, message: '프레임 용량이 512 KiB를 초과했습니다.' }, noStore);
    }

    if (body.length < 4 || body[0] !== 0xff || body[1] !== 0xd8 || body[body.length - 2] !== 0xff || body[body.length - 1] !== 0xd9) {
      return sendJson(res, 400, { ok: false, message: '유효한 JPEG 이미지가 아닙니다.' }, noStore);
    }

    // A closed site takes no photos (class time, outside hours, camera switched off by an admin).
    const policy = await readPolicy(store, env, currentMs);
    const { open, reason } = isOpenNow(policy, new Date(currentMs));
    if (!open) {
      return sendJson(res, 200, { ok: true, closed: true, reason }, noStore);
    }

    // Today's sending time, counted once per COUNT_EVERY photos and paid in advance.
    const { dateStr } = getKstParts(new Date(currentMs));
    if (state.count % COUNT_EVERY === 0) {
      const key = usedKey(dateStr);
      const used = await store.incr(key);
      if (used === 1) await store.expire(key, USED_TTL);
      state.overDate = used > limitUnits(getBroadcast(policy).dailyMinutes) ? dateStr : null;
    }
    if (state.overDate === dateStr) {
      state.count = 0; // ask the store again on the next try
      return sendJson(res, 200, { ok: true, over: true }, noStore);
    }
    state.count += 1;
    state.standby = false;

    // The newest photo replaces the one before it. It is the only one the site holds.
    await store.set(PHOTO_KEY, packPhoto(capturedAt, body), { ex: PHOTO_TTL });

    const width = Number(req.headers?.['x-frame-width']) || 0;
    const height = Number(req.headers?.['x-frame-height']) || 0;
    const sample = req.headers?.['x-bread-sample'] === 'true';
    const sig = `${width}x${height}:${sample}:${broadcastApplied}`;
    if (currentMs - state.metaAt >= META_EVERY_MS || currentMs < state.metaAt || sig !== state.metaSig) {
      state.metaAt = currentMs;
      state.metaSig = sig;
      const meta = {
        seq: Math.floor(currentMs / 1000),
        capturedAt,
        lastSeenAt: currentMs,
        width,
        height,
        sample,
        bytes: body.length,
        inventory,
        broadcastApplied,
      };
      await store.set(META_KEY, JSON.stringify(meta), { ex: META_TTL });
      state.meta = meta;
    }

    return sendJson(res, 200, { ok: true, bytes: body.length }, noStore);
  };
}

export default createDeviceFrameHandler();

import { getStore } from '../_lib/store.js';
import { readRawBody, safeEqual, sendJson } from '../_lib/policy.js';

const MAX_FRAME_BYTES = 512 * 1024;
const MAX_INVENTORY_HEADER = 8192;
const FRAME_TTL_SECONDS = 300;
const STANDBY_KEY = 'jb:standby';
const STANDBY_TTL_SECONDS = 900;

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
      await store.set(STANDBY_KEY, String(currentMs), { ex: STANDBY_TTL_SECONDS });
      return sendJson(res, 200, { ok: true, heartbeat: true, standby: true }, noStore);
    }

    if (isHeartbeat) {
      const rawMeta = await store.get('jb:latest_meta');
      if (!rawMeta) {
        return sendJson(res, 200, { ok: true, heartbeat: true, hasFrame: false }, noStore);
      }
      try {
        const meta = JSON.parse(rawMeta);
        meta.lastSeenAt = currentMs;
        if (inventory) meta.inventory = inventory;
        if (broadcastApplied !== null) meta.broadcastApplied = broadcastApplied;
        await store.set('jb:latest_meta', JSON.stringify(meta), { ex: FRAME_TTL_SECONDS });
        await store.expire(`jb:frame:${meta.seq}`, FRAME_TTL_SECONDS);
        return sendJson(res, 200, { ok: true, heartbeat: true, seq: meta.seq }, noStore);
      } catch {
        return sendJson(res, 200, { ok: true, heartbeat: true, hasFrame: false }, noStore);
      }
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

    const seq = await store.incr('jb:frame_seq');
    const width = Number(req.headers?.['x-frame-width']) || 0;
    const height = Number(req.headers?.['x-frame-height']) || 0;
    const sample = req.headers?.['x-bread-sample'] === 'true';

    const meta = {
      seq,
      capturedAt,
      lastSeenAt: currentMs,
      width,
      height,
      sample,
      bytes: body.length,
      inventory,
      broadcastApplied,
    };

    await store.set(`jb:frame:${seq}`, body.toString('base64'), { ex: FRAME_TTL_SECONDS });
    await store.set('jb:latest_meta', JSON.stringify(meta), { ex: FRAME_TTL_SECONDS });

    return sendJson(res, 200, { ok: true, seq, bytes: body.length }, noStore);
  };
}

export default createDeviceFrameHandler();

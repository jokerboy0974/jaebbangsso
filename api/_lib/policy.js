import { createHash, timingSafeEqual } from 'node:crypto';

export const DEFAULT_POLICY = {
  mode: 'scheduled',
  cameraEnabled: true,
  weekdays: [1, 2, 3, 4, 5],
  opens: '08:00',
  closes: '17:00',
  closedDates: [],
  watchSeconds: 60,
  dailySeconds: 300,
  cooldownSeconds: 30,
  staleSeconds: 90,
  pollIntervalMs: 2000,
};

export function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function getKstParts(date = new Date()) {
  const kstMs = date.getTime() + 9 * 60 * 60 * 1000;
  const kst = new Date(kstMs);
  const year = kst.getUTCFullYear();
  const month = String(kst.getUTCMonth() + 1).padStart(2, '0');
  const day = String(kst.getUTCDate()).padStart(2, '0');
  const hour = kst.getUTCHours();
  const minute = kst.getUTCMinutes();
  const jsDay = kst.getUTCDay();
  const isoWeekday = jsDay === 0 ? 7 : jsDay;
  return {
    dateStr: `${year}-${month}-${day}`,
    isoWeekday,
    minutes: hour * 60 + minute,
  };
}

function parseMinutes(hhmm) {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
}

export function isOpenNow(policy, date = new Date()) {
  if (!policy.cameraEnabled) return { open: false, reason: 'camera_off' };
  if (policy.mode === 'always_open') return { open: true, reason: 'open' };
  const { dateStr, isoWeekday, minutes } = getKstParts(date);
  if (Array.isArray(policy.closedDates) && policy.closedDates.includes(dateStr)) {
    return { open: false, reason: 'closed_date' };
  }
  if (!Array.isArray(policy.weekdays) || !policy.weekdays.includes(isoWeekday)) {
    return { open: false, reason: 'closed_hours' };
  }
  const start = parseMinutes(policy.opens);
  const end = parseMinutes(policy.closes);
  if (minutes < start || minutes > end) {
    return { open: false, reason: 'closed_hours' };
  }
  return { open: true, reason: 'open' };
}

export async function getPolicy(store, env = process.env) {
  const merged = { ...DEFAULT_POLICY };
  const raw = await store.get('jb:settings');
  if (raw) {
    try {
      Object.assign(merged, JSON.parse(raw));
    } catch {
      /* Ignore malformed settings override */
    }
  }
  if (env.CAMERA_ALWAYS_OPEN === 'true') merged.mode = 'always_open';
  if (env.CAMERA_ENABLED === 'false') merged.cameraEnabled = false;
  return merged;
}

export function hashViewerId(viewerId, secret) {
  return createHash('sha256').update(`${secret || 'jaebbangso'}:${viewerId}`).digest('hex').slice(0, 32);
}

export function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of String(header).split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

export function formatViewerCookie(viewerId, isHttps) {
  const parts = [
    `jb_vid=${encodeURIComponent(viewerId)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=604800',
  ];
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
}

export function isSameOrigin(req, siteOrigin) {
  const secFetchSite = req.headers?.['sec-fetch-site'];
  if (secFetchSite && secFetchSite === 'cross-site') return false;

  const origin = req.headers?.origin;
  if (!origin) return true;
  if (siteOrigin) {
    try {
      return new URL(origin).origin === new URL(siteOrigin).origin;
    } catch {
      return false;
    }
  }
  const host = req.headers?.host;
  if (!host) return false;
  return origin === `https://${host}` || origin === `http://${host}`;
}

export function sendJson(res, status, data, headers = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  for (const [k, v] of Object.entries(headers)) {
    res.setHeader(k, v);
  }
  res.end(JSON.stringify(data));
}

export async function readRawBody(req, maxBytes = 600 * 1024) {
  if (req.body !== undefined && req.body !== null) {
    if (Buffer.isBuffer(req.body)) return req.body;
    if (typeof req.body === 'string') return Buffer.from(req.body, 'utf8');
    if (typeof req.body === 'object') return Buffer.from(JSON.stringify(req.body), 'utf8');
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      const err = new Error('Payload too large');
      err.statusCode = 413;
      throw err;
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

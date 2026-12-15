import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { DEFAULT_POLICY, getBroadcast, getTimetable, parseCookies, safeEqual } from './policy.js';
import { getAccess, validateAccess } from './access.js';

export const ADMIN_COOKIE_NAME = 'jb_admin';
export const ADMIN_SESSION_TTL_SECONDS = 8 * 60 * 60;
export const ADMIN_LOGIN_MAX_FAILS = 5;
export const ADMIN_LOGIN_WINDOW_SECONDS = 15 * 60;
export const SCRYPT_DEFAULTS = { N: 16384, r: 8, p: 1, keylen: 64 };

export const ALLOWED_SETTINGS_KEYS = new Set([
  'mode',
  'cameraEnabled',
  'weekdays',
  'opens',
  'closes',
  'closedDates',
  'watchSeconds',
  'dailySeconds',
  'cooldownSeconds',
  'staleSeconds',
  'pollIntervalMs',
  'broadcast',
  'timetable',
  'access',
]);

const BROADCAST_INT_RANGES = [
  ['height', 240, 1080, '영상 높이는 240~1080 정수여야 합니다.'],
  ['quality', 30, 95, '사진 품질은 30~95 정수여야 합니다.'],
  ['intervalSeconds', 1, 60, '사진 간격은 1~60초 정수여야 합니다.'],
  ['videoFps', 5, 30, '영상 FPS는 5~30 정수여야 합니다.'],
  ['videoKbps', 100, 1500, '영상 전송량은 100~1500 kbps 정수여야 합니다.'],
  ['videoDailyMinutes', 5, 600, '하루 영상 시간은 5~600분 정수여야 합니다.'],
];

/**
 * Validate the broadcast part of a settings update. The client never sets `revision`:
 * it moves only when a value really changed, so the Pi re-applies settings only then.
 */
function validateBroadcast(input, current, nowMs) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, message: '송출 설정 형식이 올바르지 않습니다.' };
  }
  const allowed = new Set(['height', 'quality', 'intervalSeconds', 'threshold', 'crop', 'video', 'videoFps', 'videoKbps', 'videoDailyMinutes']);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) return { ok: false, message: '허용되지 않은 송출 설정 항목이 포함되어 있습니다.' };
  }
  const next = { ...current, ...input };
  for (const [field, min, max, message] of BROADCAST_INT_RANGES) {
    if (!Number.isInteger(next[field]) || next[field] < min || next[field] > max) return { ok: false, message };
  }
  if (typeof next.threshold !== 'number' || !Number.isFinite(next.threshold) || next.threshold < 0.5 || next.threshold > 20) {
    return { ok: false, message: '변화 기준은 0.5~20 사이의 숫자여야 합니다.' };
  }
  next.threshold = Math.round(next.threshold * 10) / 10;
  if (typeof next.video !== 'boolean') {
    return { ok: false, message: '영상 설정은 켜기 또는 끄기여야 합니다.' };
  }
  if (next.crop !== null) {
    const crop = next.crop;
    if (!Array.isArray(crop) || crop.length !== 4 || crop.some((part) => !Number.isInteger(part) || part < 0 || part > 100)) {
      return { ok: false, message: '내보낼 영역은 0~100 사이 정수 네 개(왼쪽, 위, 너비, 높이 %)여야 합니다.' };
    }
    const [left, top, width, height] = crop;
    if (width < 10 || height < 10 || left + width > 100 || top + height > 100) {
      return { ok: false, message: '내보낼 영역은 너비와 높이가 10% 이상이고 화면 안에 있어야 합니다.' };
    }
    next.crop = left === 0 && top === 0 && width === 100 && height === 100 ? null : [left, top, width, height];
  }
  // videoDailyMinutes is enforced by the site, not the Pi, so it does not make a new revision.
  const same = ['height', 'quality', 'intervalSeconds', 'threshold', 'video', 'videoFps', 'videoKbps'].every((key) => next[key] === current[key])
    && JSON.stringify(next.crop) === JSON.stringify(current.crop);
  next.revision = same ? current.revision : Math.max(Math.floor(nowMs), (current.revision || 0) + 1);
  return { ok: true, broadcast: next };
}

const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function validateTimetable(input, current) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, message: '시간표 형식이 올바르지 않습니다.' };
  }
  const allowed = new Set(['enabled', 'leadMinutes', 'periods']);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) return { ok: false, message: '허용되지 않은 시간표 항목이 포함되어 있습니다.' };
  }
  const next = { ...current, ...input };
  if (typeof next.enabled !== 'boolean') {
    return { ok: false, message: '시간표 사용 여부는 켜기 또는 끄기여야 합니다.' };
  }
  if (!Number.isInteger(next.leadMinutes) || next.leadMinutes < 0 || next.leadMinutes > 30) {
    return { ok: false, message: '교시가 끝나기 전에 여는 시간은 0~30분 정수여야 합니다.' };
  }
  if (!Array.isArray(next.periods) || next.periods.length > 14) {
    return { ok: false, message: '교시는 최대 14개까지 등록할 수 있습니다.' };
  }
  const periods = [];
  for (const period of next.periods) {
    const ok = period && typeof period === 'object' && typeof period.start === 'string' && typeof period.end === 'string'
      && HHMM_RE.test(period.start) && HHMM_RE.test(period.end) && Object.keys(period).length === 2;
    if (!ok) return { ok: false, message: '교시는 시작과 끝을 HH:MM 형식으로 적어야 합니다.' };
    if (toMinutes(period.start) >= toMinutes(period.end)) {
      return { ok: false, message: '교시의 끝 시각은 시작 시각보다 늦어야 합니다.' };
    }
    periods.push({ start: period.start, end: period.end });
  }
  periods.sort((a, b) => toMinutes(a.start) - toMinutes(b.start));
  for (let i = 1; i < periods.length; i += 1) {
    if (toMinutes(periods[i].start) < toMinutes(periods[i - 1].end)) {
      return { ok: false, message: '교시 시간이 서로 겹칩니다.' };
    }
  }
  if (next.enabled && periods.length === 0) {
    return { ok: false, message: '시간표를 쓰려면 교시를 한 개 이상 적어야 합니다.' };
  }
  next.periods = periods;
  return { ok: true, timetable: next };
}
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const HEX_RE = /^[0-9a-f]+$/i;

/**
 * Hash an admin password with Node scrypt and a 16-byte random salt.
 */
export function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 8) {
    throw new Error('Password must be at least 8 characters.');
  }
  const salt = randomBytes(16);
  const { N, r, p, keylen } = SCRYPT_DEFAULTS;
  const hash = scryptSync(password, salt, keylen, { N, r, p });
  return `scrypt$${N}$${r}$${p}$${salt.toString('hex')}$${hash.toString('hex')}`;
}

/**
 * Verify a candidate password against a stored scrypt hash in constant time.
 */
export function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || password.length === 0 || typeof storedHash !== 'string') {
    return false;
  }
  const parts = storedHash.replace(/\s+/g, '').split('$');
  let N = SCRYPT_DEFAULTS.N;
  let r = SCRYPT_DEFAULTS.r;
  let p = SCRYPT_DEFAULTS.p;
  let saltHex = '';
  let hashHex = '';

  if (parts.length === 6 && parts[0] === 'scrypt') {
    N = Number(parts[1]);
    r = Number(parts[2]);
    p = Number(parts[3]);
    saltHex = parts[4];
    hashHex = parts[5];
  } else if (parts.length === 3 && parts[0] === 'scrypt') {
    saltHex = parts[1];
    hashHex = parts[2];
  } else {
    return false;
  }

  const isPowerOfTwo = Number.isInteger(N) && N >= 16384 && N <= 65536 && (N & (N - 1)) === 0;
  if (!isPowerOfTwo || !Number.isInteger(r) || r < 8 || r > 16 || !Number.isInteger(p) || p < 1 || p > 4) {
    return false;
  }
  if (!HEX_RE.test(saltHex) || saltHex.length < 16 || saltHex.length % 2 !== 0) {
    return false;
  }
  if (!HEX_RE.test(hashHex) || hashHex.length !== SCRYPT_DEFAULTS.keylen * 2) {
    return false;
  }

  try {
    const salt = Buffer.from(saltHex, 'hex');
    const expected = Buffer.from(hashHex, 'hex');
    const derived = scryptSync(password, salt, expected.length, { N, r, p });
    return derived.length === expected.length && timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function isAdminConfigured(env = process.env) {
  return Boolean(
    String(env?.ADMIN_USERNAME || '').trim() &&
    String(env?.ADMIN_PASSWORD_HASH || '').trim()
  );
}

export function getClientIpHash(req, secret) {
  const xff = req.headers?.['x-forwarded-for'];
  const firstIp = typeof xff === 'string' && xff.trim()
    ? xff.split(',')[0].trim()
    : (req.socket?.remoteAddress || 'unknown');
  return createHash('sha256')
    .update(`${secret || 'jaebbangso'}:admin_ip:${firstIp}`)
    .digest('hex')
    .slice(0, 32);
}

export function hashSessionToken(token) {
  return createHash('sha256').update(`jb_admin_session:${token}`).digest('hex');
}

export function formatAdminCookie(token, isHttps, maxAge = ADMIN_SESSION_TTL_SECONDS) {
  const parts = [
    `${ADMIN_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ];
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
}

export async function createAdminSession(store, username) {
  const token = randomBytes(32).toString('base64url');
  const csrfToken = randomBytes(24).toString('base64url');
  const key = `jb:admin_session:${hashSessionToken(token)}`;
  await store.set(
    key,
    JSON.stringify({ username, csrfToken, createdAt: Date.now() }),
    { ex: ADMIN_SESSION_TTL_SECONDS }
  );
  return { token, csrfToken };
}

export async function getAdminSession(req, store) {
  const cookies = parseCookies(req.headers?.cookie);
  const token = cookies[ADMIN_COOKIE_NAME];
  if (!token) return null;
  const key = `jb:admin_session:${hashSessionToken(token)}`;
  const raw = await store.get(key);
  if (!raw) return null;
  try {
    const data = JSON.parse(raw);
    if (!data?.username || !data?.csrfToken) return null;
    return {
      token,
      key,
      username: String(data.username),
      csrfToken: String(data.csrfToken),
      createdAt: Number(data.createdAt) || 0,
    };
  } catch {
    return null;
  }
}

function toMinutes(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

function isValidCalendarDate(dateStr) {
  const match = DATE_RE.exec(dateStr);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utc = new Date(Date.UTC(year, month - 1, day));
  return (
    utc.getUTCFullYear() === year &&
    utc.getUTCMonth() === month - 1 &&
    utc.getUTCDate() === day
  );
}

/**
 * Validate and normalize admin settings update payload against allowed schema.
 */
export function validateSettingsPayload(payload, currentPolicy = DEFAULT_POLICY, nowMs = Date.now()) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, message: '올바른 JSON 객체 형식이 아닙니다.' };
  }
  for (const key of Object.keys(payload)) {
    if (!ALLOWED_SETTINGS_KEYS.has(key)) {
      return { ok: false, message: '허용되지 않은 설정 항목이 포함되어 있습니다.' };
    }
  }

  const base = {};
  for (const key of ALLOWED_SETTINGS_KEYS) {
    base[key] = currentPolicy && key in currentPolicy ? currentPolicy[key] : DEFAULT_POLICY[key];
  }
  const merged = { ...base, ...payload };

  const currentBroadcast = getBroadcast(currentPolicy);
  if ('broadcast' in payload) {
    const result = validateBroadcast(payload.broadcast, currentBroadcast, nowMs);
    if (!result.ok) return result;
    merged.broadcast = result.broadcast;
  } else {
    merged.broadcast = currentBroadcast;
  }

  const currentTimetable = getTimetable(currentPolicy);
  if ('timetable' in payload) {
    const result = validateTimetable(payload.timetable, currentTimetable);
    if (!result.ok) return result;
    merged.timetable = result.timetable;
  } else {
    merged.timetable = currentTimetable;
  }

  const currentAccess = getAccess(currentPolicy);
  if ('access' in payload) {
    const result = validateAccess(payload.access, currentAccess);
    if (!result.ok) return result;
    merged.access = result.access;
  } else {
    merged.access = currentAccess;
  }

  if (merged.mode !== 'scheduled' && merged.mode !== 'always_open') {
    return { ok: false, message: '운영 모드는 scheduled 또는 always_open이어야 합니다.' };
  }
  if (typeof merged.cameraEnabled !== 'boolean') {
    return { ok: false, message: '카메라 전원 설정은 true 또는 false여야 합니다.' };
  }
  if (!Array.isArray(merged.weekdays)) {
    return { ok: false, message: '운영 요일 형식이 올바르지 않습니다.' };
  }
  const weekdaySet = new Set();
  for (const d of merged.weekdays) {
    if (!Number.isInteger(d) || d < 1 || d > 7) {
      return { ok: false, message: '운영 요일은 1(월)~7(일) 정수만 허용됩니다.' };
    }
    weekdaySet.add(d);
  }
  merged.weekdays = [...weekdaySet].sort((a, b) => a - b);

  if (typeof merged.opens !== 'string' || !HHMM_RE.test(merged.opens)) {
    return { ok: false, message: '여는 시각은 HH:MM(00:00~23:59) 형식이어야 합니다.' };
  }
  if (typeof merged.closes !== 'string' || !HHMM_RE.test(merged.closes)) {
    return { ok: false, message: '닫는 시각은 HH:MM(00:00~23:59) 형식이어야 합니다.' };
  }
  if (toMinutes(merged.opens) >= toMinutes(merged.closes)) {
    return { ok: false, message: '닫는 시각은 여는 시각보다 늦어야 합니다.' };
  }

  if (!Array.isArray(merged.closedDates)) {
    return { ok: false, message: '휴교일 목록 형식이 올바르지 않습니다.' };
  }
  const dateSet = new Set();
  for (const item of merged.closedDates) {
    if (typeof item !== 'string' || !isValidCalendarDate(item)) {
      return { ok: false, message: '휴교일은 실제 존재하는 YYYY-MM-DD 날짜여야 합니다.' };
    }
    dateSet.add(item);
  }
  if (dateSet.size > 60) {
    return { ok: false, message: '휴교일은 최대 60개까지 등록할 수 있습니다.' };
  }
  merged.closedDates = [...dateSet].sort();

  const intRanges = [
    ['watchSeconds', 15, 300, '1회 시청 시간은 15~300초 정수여야 합니다.'],
    ['dailySeconds', 60, 1800, '일일 시청 한도는 60~1800초 정수여야 합니다.'],
    ['cooldownSeconds', 0, 300, '재시청 대기 시간은 0~300초 정수여야 합니다.'],
    ['staleSeconds', 30, 600, '연결 끊김 판정 시간은 30~600초 정수여야 합니다.'],
    ['pollIntervalMs', 1000, 10000, '상태 폴링 주기는 1000~10000ms 정수여야 합니다.'],
  ];
  for (const [field, min, max, message] of intRanges) {
    const val = merged[field];
    if (!Number.isInteger(val) || val < min || val > max) {
      return { ok: false, message };
    }
  }
  if (merged.dailySeconds < merged.watchSeconds) {
    return { ok: false, message: '일일 시청 한도는 1회 시청 시간 이상이어야 합니다.' };
  }

  return { ok: true, settings: merged };
}

export { safeEqual };

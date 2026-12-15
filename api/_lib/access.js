/**
 * "School only" access. Decided on the server when watch time is requested (/api/watch);
 * pictures and video need the key that /api/watch hands out, so this one check covers them.
 *
 *   mode 'off'                  no restriction
 *   mode 'network'              only requests arriving from a registered school network address
 *   mode 'network_or_location'  as above, or a device that reports a position near the school
 *
 * A network address is what the internet sees (the school's shared public address), so it cannot
 * tell a phone on mobile data at school from one elsewhere; that is what the position check is for.
 * The position is reported by the device and can be faked; it is compared and then dropped,
 * never stored. Nothing here takes an address or a URL from the viewer.
 */
export const ACCESS_MODES = ['off', 'network', 'network_or_location'];
export const DEFAULT_ACCESS = { mode: 'off', networks: [], lat: null, lng: null, radiusM: 500 };

const IPV4_RE = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const IPV6_RE = /^[0-9a-f:]{2,39}$/i;

export function getAccess(policy) {
  const stored = policy && typeof policy.access === 'object' && policy.access ? policy.access : {};
  const out = { ...DEFAULT_ACCESS };
  for (const key of Object.keys(DEFAULT_ACCESS)) {
    if (key in stored) out[key] = stored[key];
  }
  if (!ACCESS_MODES.includes(out.mode)) out.mode = 'off';
  if (!Array.isArray(out.networks)) out.networks = [];
  return out;
}

/** The address the request came from, as set by the hosting platform (not by the page). */
export function clientAddress(req) {
  const real = req.headers?.['x-real-ip'];
  if (typeof real === 'string' && real.trim()) return real.trim();
  const forwarded = req.headers?.['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) return forwarded.split(',')[0].trim();
  return '';
}

function ipv4Number(address) {
  return address.split('.').reduce((sum, part) => sum * 256 + Number(part), 0);
}

/** One entry: an IPv4 address, an IPv4 range like 203.0.113.0/24 (/16 to /32), or an exact IPv6 address. */
export function normalizeNetwork(entry) {
  if (typeof entry !== 'string') return null;
  const text = entry.trim().toLowerCase();
  const [address, bits, extra] = text.split('/');
  if (extra !== undefined) return null;
  if (IPV4_RE.test(address)) {
    if (bits === undefined) return address;
    if (!/^\d{1,2}$/.test(bits)) return null;
    const size = Number(bits);
    if (size < 16 || size > 32) return null;
    return size === 32 ? address : `${address}/${size}`;
  }
  if (bits === undefined && IPV6_RE.test(address) && address.includes(':')) return address;
  return null;
}

export function addressAllowed(address, networks) {
  if (!address || !Array.isArray(networks)) return false;
  const mine = address.trim().toLowerCase().replace(/^::ffff:/, '');
  for (const entry of networks) {
    const [base, bits] = String(entry).split('/');
    if (bits === undefined) {
      if (base === mine) return true;
    } else if (IPV4_RE.test(mine) && IPV4_RE.test(base)) {
      const shift = 2 ** (32 - Number(bits));
      if (Math.floor(ipv4Number(mine) / shift) === Math.floor(ipv4Number(base) / shift)) return true;
    }
  }
  return false;
}

export function distanceMeters(lat1, lng1, lat2, lng2) {
  const rad = (deg) => (deg * Math.PI) / 180;
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2
    + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
  return 6371000 * 2 * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function validCoords(coords) {
  return Boolean(coords) && typeof coords.lat === 'number' && typeof coords.lng === 'number'
    && Number.isFinite(coords.lat) && Number.isFinite(coords.lng)
    && Math.abs(coords.lat) <= 90 && Math.abs(coords.lng) <= 180;
}

/**
 * -> { ok: true } or { ok: false, needLocation } (needLocation: reporting a position may help).
 */
export function checkAccess(policy, req, coords = null) {
  const access = getAccess(policy);
  if (access.mode === 'off') return { ok: true };
  if (addressAllowed(clientAddress(req), access.networks)) return { ok: true };
  const canLocate = access.mode === 'network_or_location' && typeof access.lat === 'number' && typeof access.lng === 'number';
  if (canLocate && validCoords(coords)) {
    const accuracy = typeof coords.accuracy === 'number' && coords.accuracy > 0 ? Math.min(coords.accuracy, 300) : 0;
    if (distanceMeters(access.lat, access.lng, coords.lat, coords.lng) <= access.radiusM + accuracy) return { ok: true };
    return { ok: false, needLocation: false };
  }
  return { ok: false, needLocation: canLocate };
}

export function validateAccess(input, current) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, message: '접속 제한 설정 형식이 올바르지 않습니다.' };
  }
  const allowed = new Set(Object.keys(DEFAULT_ACCESS));
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) return { ok: false, message: '허용되지 않은 접속 제한 항목이 포함되어 있습니다.' };
  }
  const next = { ...current, ...input };
  if (!ACCESS_MODES.includes(next.mode)) {
    return { ok: false, message: '접속 제한 방식이 올바르지 않습니다.' };
  }
  if (!Array.isArray(next.networks) || next.networks.length > 8) {
    return { ok: false, message: '학교 네트워크 주소는 최대 8개까지 등록할 수 있습니다.' };
  }
  const networks = [];
  for (const entry of next.networks) {
    const clean = normalizeNetwork(entry);
    if (!clean) return { ok: false, message: '학교 네트워크 주소는 203.0.113.7 또는 203.0.113.0/24 같은 형식이어야 합니다.' };
    if (!networks.includes(clean)) networks.push(clean);
  }
  next.networks = networks;
  const hasPlace = next.lat !== null || next.lng !== null;
  if (hasPlace && !validCoords({ lat: next.lat, lng: next.lng })) {
    return { ok: false, message: '학교 위치(위도·경도)가 올바르지 않습니다.' };
  }
  if (hasPlace) {
    next.lat = Math.round(next.lat * 1e5) / 1e5;
    next.lng = Math.round(next.lng * 1e5) / 1e5;
  }
  if (!Number.isInteger(next.radiusM) || next.radiusM < 100 || next.radiusM > 3000) {
    return { ok: false, message: '허용 반경은 100~3000 m 정수여야 합니다.' };
  }
  if (next.mode !== 'off' && networks.length === 0 && !(next.mode === 'network_or_location' && hasPlace)) {
    return { ok: false, message: '접속 제한을 켜려면 학교 네트워크 주소나 학교 위치를 먼저 등록해야 합니다. (아무도 볼 수 없게 됩니다)' };
  }
  return { ok: true, access: next };
}

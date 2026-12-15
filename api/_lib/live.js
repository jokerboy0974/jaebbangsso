/**
 * H.264 live video prototype (admin-only preview).
 *
 * The Pi encodes short fragmented-MP4 pieces only while somebody asks for them ("want"),
 * posts them here, and a logged-in admin's test page plays them with Media Source Extensions.
 * Students never see this path, and no address is ever taken from a client.
 */
export const LIVE_WANT_KEY = 'jb:live:want';
export const LIVE_META_KEY = 'jb:live:meta';
export const LIVE_WANT_TTL = 15; // seconds the Pi keeps encoding after the last request
export const LIVE_META_TTL = 20;
export const LIVE_INIT_TTL = 900;
export const LIVE_SEGMENT_TTL = 30;
export const LIVE_MAX_BYTES = 1024 * 1024; // one piece (2 s at well under 4 Mbit/s)

export const liveInitKey = (epoch) => `jb:live:init:${epoch}`;
export const liveSegmentKey = (epoch, n) => `jb:live:seg:${epoch}:${n}`;

/** A positive safe integer from a query value, or null. */
export function liveNumber(value, max = Number.MAX_SAFE_INTEGER) {
  if (typeof value !== 'string' || !/^\d{1,16}$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number <= max ? number : null;
}

/** The type of the first MP4 box in a buffer ('ftyp', 'moof', ...), or ''. */
export function firstBoxType(body) {
  if (!Buffer.isBuffer(body) || body.length < 8) return '';
  const size = body.readUInt32BE(0);
  if (size < 8 || size > body.length) return '';
  return body.toString('latin1', 4, 8);
}

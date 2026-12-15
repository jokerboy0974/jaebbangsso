import { createHmac } from 'node:crypto';
import { safeEqual } from './policy.js';

/**
 * A short-lived key that /api/watch hands to a viewer who was granted watch time.
 * Photos are only served to requests that carry a valid key, so the
 * watch limits (and the school-only rule) cannot be skipped by calling those addresses directly.
 *
 * The key is the same for everybody within one minute, so the CDN can still share one copy
 * of a photo between viewers. It stops working two to three minutes after it was issued;
 * a viewer who is still watching gets a fresh one from /api/watch.
 * It is an HMAC over the minute number: it names no address and grants nothing else.
 */
const SLOT_MS = 60_000;
const KEEP_SLOTS = 2;
const KEY_RE = /^(\d{1,12})\.([0-9a-f]{32})$/;

function secretOf(env) {
  return String(env?.WATCH_TOKEN_SECRET || env?.BREAD_DEVICE_TOKEN || '');
}

function sign(secret, slot) {
  return createHmac('sha256', secret).update(`jb-view:${slot}`).digest('hex').slice(0, 32);
}

export function makeViewKey(env, nowMs) {
  const secret = secretOf(env);
  if (!secret) return '';
  const slot = Math.floor(nowMs / SLOT_MS);
  return `${slot}.${sign(secret, slot)}`;
}

export function checkViewKey(env, key, nowMs) {
  const secret = secretOf(env);
  const match = typeof key === 'string' ? KEY_RE.exec(key) : null;
  if (!secret || !match) return false;
  const slot = Number(match[1]);
  const current = Math.floor(nowMs / SLOT_MS);
  if (!Number.isSafeInteger(slot) || slot > current || current - slot > KEEP_SLOTS) return false;
  return safeEqual(match[2], sign(secret, slot));
}

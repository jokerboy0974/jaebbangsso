import assert from 'node:assert/strict';
import test from 'node:test';
import { MemoryStore } from '../_lib/store.js';
import { createDeviceFrameHandler } from '../device/frame.js';
import { createStatusHandler } from '../status.js';
import { createWatchHandler } from '../watch.js';
import { createFrameHandler } from '../frame.js';
import adminHandler from '../admin/[...slug].js';

const SAMPLE_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0xff, 0xd9]);

function mockRes() {
  const headers = {};
  let bodyBuffer = Buffer.alloc(0);
  const res = {
    statusCode: 200,
    setHeader(k, v) {
      headers[k.toLowerCase()] = v;
    },
    end(chunk) {
      if (chunk !== undefined) {
        bodyBuffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      }
    },
    json() {
      return JSON.parse(bodyBuffer.toString('utf8'));
    },
    buffer() {
      return bodyBuffer;
    },
    headers,
  };
  return res;
}

function makeEnv(overrides = {}) {
  return {
    BREAD_DEVICE_TOKEN: 'pi-secret-token-1234',
    WATCH_TOKEN_SECRET: 'watch-hmac-secret',
    CAMERA_ALWAYS_OPEN: 'true',
    SITE_ORIGIN: 'https://jaebbangso.vercel.app',
    ...overrides,
  };
}

test('device/frame rejects unauthorized tokens and accepts valid JPEG + heartbeat', async () => {
  let currentMs = 1_700_000_000_000;
  const store = new MemoryStore(() => currentMs);
  const env = makeEnv();
  const deviceHandler = createDeviceFrameHandler({ store, env, now: () => currentMs });
  const statusHandler = createStatusHandler({ store, env, now: () => currentMs });

  const badRes = mockRes();
  await deviceHandler({ method: 'POST', url: '/api/device/frame', headers: { authorization: 'Bearer wrong' }, body: SAMPLE_JPEG }, badRes);
  assert.equal(badRes.statusCode, 403);

  const okRes = mockRes();
  const invPayload = {
    available: true,
    filledCount: 2,
    totalSlots: 28,
    rows: [{ floor: 5, slots: [{ id: '51', occupied: true }, { id: '53', occupied: true }] }],
  };
  await deviceHandler(
    {
      method: 'POST',
      url: '/api/device/frame',
      headers: {
        authorization: `Bearer ${env.BREAD_DEVICE_TOKEN}`,
        'x-frame-width': '720',
        'x-frame-height': '1080',
        'x-bread-inventory': Buffer.from(JSON.stringify(invPayload), 'utf8').toString('base64'),
      },
      body: SAMPLE_JPEG,
    },
    okRes
  );
  assert.equal(okRes.statusCode, 200);
  assert.equal(okRes.json().seq, 1);

  currentMs += 100_000;
  const staleRes = mockRes();
  await statusHandler({ method: 'GET', url: '/api/status', headers: {} }, staleRes);
  assert.equal(staleRes.json().stale, true);
  assert.equal(staleRes.json().inventory.available, true);
  assert.equal(staleRes.json().inventory.filledCount, 2);

  const beatRes = mockRes();
  await deviceHandler(
    {
      method: 'POST',
      url: '/api/device/frame?heartbeat=1',
      headers: { authorization: `Bearer ${env.BREAD_DEVICE_TOKEN}` },
      body: '{}',
    },
    beatRes
  );
  assert.equal(beatRes.statusCode, 200);

  const freshRes = mockRes();
  await statusHandler({ method: 'GET', url: '/api/status', headers: {} }, freshRes);
  assert.equal(freshRes.json().stale, false);
  assert.match(freshRes.headers['cache-control'], /s-maxage=2/);
  assert.equal(JSON.stringify(freshRes.json()).includes(env.BREAD_DEVICE_TOKEN), false);
});

test('watch enforces empty JSON, refresh freeze, cooldown, and daily limit', async () => {
  let currentMs = 1_700_000_000_000;
  const store = new MemoryStore(() => currentMs);
  const env = makeEnv();
  const watchHandler = createWatchHandler({ store, env, now: () => currentMs });

  // Reject arbitrary URL/settings payload
  const tamperRes = mockRes();
  await watchHandler(
    {
      method: 'POST',
      headers: { origin: env.SITE_ORIGIN },
      body: JSON.stringify({ cameraUrl: 'https://evil.example/stream.mjpg' }),
    },
    tamperRes
  );
  assert.equal(tamperRes.statusCode, 400);

  // First watch succeeds (60s)
  const firstRes = mockRes();
  await watchHandler({ method: 'POST', headers: { origin: env.SITE_ORIGIN }, body: '{}' }, firstRes);
  assert.equal(firstRes.statusCode, 200);
  const cookieHeader = firstRes.headers['set-cookie'].split(';')[0];
  const firstExp = firstRes.json().expiresAt;

  // Refresh 20s later keeps exact same expiration
  currentMs += 20_000;
  const refreshRes = mockRes();
  await watchHandler({ method: 'POST', headers: { origin: env.SITE_ORIGIN, cookie: cookieHeader }, body: '{}' }, refreshRes);
  assert.equal(refreshRes.statusCode, 200);
  assert.equal(refreshRes.json().expiresAt, firstExp);

  // After 60s expiry, cooldown (30s) returns 429
  currentMs += 45_000;
  const coolRes = mockRes();
  await watchHandler({ method: 'POST', headers: { origin: env.SITE_ORIGIN, cookie: cookieHeader }, body: '{}' }, coolRes);
  assert.equal(coolRes.statusCode, 429);
  assert.equal(coolRes.json().reason, 'cooldown');

  // Exhaust remaining 4 watches (total 5 * 60 = 300s) then verify daily_limit
  for (let i = 0; i < 4; i++) {
    currentMs += 95_000;
    const r = mockRes();
    await watchHandler({ method: 'POST', headers: { origin: env.SITE_ORIGIN, cookie: cookieHeader }, body: '{}' }, r);
    assert.equal(r.statusCode, 200);
  }
  currentMs += 95_000;
  const dailyRes = mockRes();
  await watchHandler({ method: 'POST', headers: { origin: env.SITE_ORIGIN, cookie: cookieHeader }, body: '{}' }, dailyRes);
  assert.equal(dailyRes.statusCode, 429);
  assert.equal(dailyRes.json().reason, 'daily_limit');
});

test('frame serves immutable JPEG by seq, blocks cross-site hotlink, and admin returns 403', async () => {
  const currentMs = 1_700_000_000_000;
  const store = new MemoryStore(() => currentMs);
  const env = makeEnv();
  const deviceHandler = createDeviceFrameHandler({ store, env, now: () => currentMs });
  const frameHandler = createFrameHandler({ store, env, now: () => currentMs });

  await deviceHandler(
    { method: 'POST', url: '/api/device/frame', headers: { authorization: `Bearer ${env.BREAD_DEVICE_TOKEN}` }, body: SAMPLE_JPEG },
    mockRes()
  );

  const hotlinkRes = mockRes();
  await frameHandler({ method: 'GET', url: '/api/frame?v=1', headers: { 'sec-fetch-site': 'cross-site' } }, hotlinkRes);
  assert.equal(hotlinkRes.statusCode, 403);

  const imgRes = mockRes();
  await frameHandler({ method: 'GET', url: '/api/frame?v=1', headers: { 'sec-fetch-site': 'same-origin' } }, imgRes);
  assert.equal(imgRes.statusCode, 200);
  assert.equal(imgRes.headers['content-type'], 'image/jpeg');
  assert.match(imgRes.headers['cache-control'], /immutable/);
  assert.deepEqual(imgRes.buffer(), SAMPLE_JPEG);

  const adminRes = mockRes();
  adminHandler({ method: 'GET', url: '/api/admin/settings' }, adminRes);
  assert.equal(adminRes.statusCode, 403);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { MemoryStore } from '../_lib/store.js';
import { createDeviceFrameHandler } from '../device/frame.js';
import { createStatusHandler } from '../status.js';
import { createWatchHandler } from '../watch.js';
import { createPauseHandler } from '../pause.js';
import { createDeviceSegmentHandler } from '../device/segment.js';
import { createLiveHandler } from '../live.js';
import { createFrameHandler } from '../frame.js';
import { createAdminHandler } from '../admin/[...slug].js';
import { hashPassword, verifyPassword } from '../_lib/adminAuth.js';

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

test('pause stops the clock: only watched time is charged, paused sessions expire', async () => {
  let currentMs = 1_700_000_000_000;
  const store = new MemoryStore(() => currentMs);
  const env = makeEnv();
  const watchHandler = createWatchHandler({ store, env, now: () => currentMs });
  const pauseHandler = createPauseHandler({ store, env, now: () => currentMs });
  let cookie = '';
  const call = async (handler, headers = {}) => {
    const res = mockRes();
    await handler({ method: 'POST', headers: { origin: env.SITE_ORIGIN, cookie, ...headers }, body: '{}' }, res);
    return res;
  };

  // Pause without a viewer cookie is harmless, and a foreign origin is refused.
  const strangerRes = await call(pauseHandler);
  assert.equal(strangerRes.statusCode, 200);
  assert.equal(strangerRes.json().paused, false);
  const foreignRes = await call(pauseHandler, { origin: 'https://evil.example' });
  assert.equal(foreignRes.statusCode, 403);

  // Watch 20 s, then pause.
  const startRes = await call(watchHandler);
  cookie = startRes.headers['set-cookie'].split(';')[0];
  assert.equal(startRes.json().remainingSeconds, 60);
  assert.equal(startRes.json().remainingDailySeconds, 300);
  currentMs += 20_000;
  const pausedRes = await call(pauseHandler);
  assert.equal(pausedRes.json().paused, true);
  assert.equal(pausedRes.json().remainingSeconds, 40);
  assert.equal(pausedRes.json().remainingDailySeconds, 280);

  // Five minutes paused: nothing is charged, and pausing twice changes nothing.
  currentMs += 300_000;
  const stillRes = await call(pauseHandler);
  assert.equal(stillRes.json().remainingSeconds, 40);
  assert.equal(stillRes.json().remainingDailySeconds, 280);

  // Resume continues with the same 40 s.
  const resumeRes = await call(watchHandler);
  assert.equal(resumeRes.statusCode, 200);
  assert.equal(resumeRes.json().remainingSeconds, 40);
  assert.equal(resumeRes.json().grantedSeconds, 60);
  assert.equal(resumeRes.json().paused, false);

  // It runs out 40 s later; cooldown starts from that moment, and 60 s were charged in total.
  currentMs += 50_000;
  const endedRes = await call(watchHandler);
  assert.equal(endedRes.statusCode, 429);
  assert.equal(endedRes.json().reason, 'cooldown');
  assert.equal(endedRes.json().retryAfterSeconds, 20);
  assert.equal(endedRes.json().remainingDailySeconds, 240);

  // A session left paused for 10 minutes is over; cooldown counts from that point.
  currentMs += 30_000;
  await call(watchHandler);
  currentMs += 10_000;
  await call(pauseHandler);
  currentMs += 600_000 + 5_000;
  const expiredRes = await call(watchHandler);
  assert.equal(expiredRes.statusCode, 429);
  assert.equal(expiredRes.json().retryAfterSeconds, 25);
  assert.equal(expiredRes.json().remainingDailySeconds, 230);

  // When less than a full watch is left for the day, the grant shrinks to what is left.
  await store.set(`jb:settings`, JSON.stringify({ dailySeconds: 100 }));
  currentMs += 60_000;
  const shortRes = await call(watchHandler);
  assert.equal(shortRes.statusCode, 200);
  assert.equal(shortRes.json().grantedSeconds, 30);
  assert.equal(shortRes.json().remainingSeconds, 30);
});

test('frame serves immutable JPEG by seq and blocks cross-site hotlink', async () => {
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
});

test('admin password hashing verifies valid password and rejects invalid hashes', () => {
  const hash = hashPassword('shic-bread-2026!');
  assert.match(hash, /^scrypt\$16384\$8\$1\$[0-9a-f]+\$[0-9a-f]+$/);
  assert.equal(verifyPassword('shic-bread-2026!', hash), true);
  assert.equal(verifyPassword('shic-bread-2026!', `${hash.slice(0, 80)}\r\n${hash.slice(80)}`), true);
  assert.equal(verifyPassword('wrong-password', hash), false);
  assert.equal(verifyPassword('shic-bread-2026!', 'scrypt$1024$8$1$00$00'), false);
  assert.equal(verifyPassword('shic-bread-2026!', 'invalid-format'), false);
});

test('admin endpoints handle unconfigured env, origin check, and login rate limit', async () => {
  let currentMs = 1_700_000_000_000;
  const store = new MemoryStore(() => currentMs);

  const unconfiguredAdmin = createAdminHandler({ store, env: makeEnv(), now: () => currentMs });
  const meUnconf = mockRes();
  await unconfiguredAdmin({ method: 'GET', url: '/api/admin/me', headers: {} }, meUnconf);
  assert.equal(meUnconf.statusCode, 200);
  assert.deepEqual(meUnconf.json(), { ok: true, configured: false, authenticated: false });

  const loginUnconf = mockRes();
  await unconfiguredAdmin(
    { method: 'POST', url: '/api/admin/login', headers: { origin: 'https://jaebbangso.vercel.app' }, body: '{"username":"a","password":"b"}' },
    loginUnconf
  );
  assert.equal(loginUnconf.statusCode, 503);

  const settingsUnauth = mockRes();
  await unconfiguredAdmin({ method: 'GET', url: '/api/admin/settings', headers: {} }, settingsUnauth);
  assert.equal(settingsUnauth.statusCode, 401);

  const env = makeEnv({
    ADMIN_USERNAME: 'shic-admin',
    ADMIN_PASSWORD_HASH: hashPassword('correct-horse-battery'),
  });
  const adminHandler = createAdminHandler({ store, env, now: () => currentMs });

  const crossOrigin = mockRes();
  await adminHandler(
    {
      method: 'POST',
      url: '/api/admin/login',
      headers: { origin: 'https://evil.example', 'x-forwarded-for': '203.0.113.10' },
      body: JSON.stringify({ username: 'shic-admin', password: 'correct-horse-battery' }),
    },
    crossOrigin
  );
  assert.equal(crossOrigin.statusCode, 403);

  for (let i = 0; i < 5; i++) {
    const badLogin = mockRes();
    await adminHandler(
      {
        method: 'POST',
        url: '/api/admin/login',
        headers: { origin: env.SITE_ORIGIN, 'x-forwarded-for': '203.0.113.10' },
        body: JSON.stringify({ username: 'shic-admin', password: 'wrong-password' }),
      },
      badLogin
    );
    assert.equal(badLogin.statusCode, 401);
  }

  const rateLimited = mockRes();
  await adminHandler(
    {
      method: 'POST',
      url: '/api/admin/login',
      headers: { origin: env.SITE_ORIGIN, 'x-forwarded-for': '203.0.113.10' },
      body: JSON.stringify({ username: 'shic-admin', password: 'correct-horse-battery' }),
    },
    rateLimited
  );
  assert.equal(rateLimited.statusCode, 429);
  assert.equal(rateLimited.json().reason, 'rate_limited');
});

test('admin login, CSRF protection, settings validation, status sync, and logout', async () => {
  // 2026-12-14 10:00:00 KST (Monday)
  const currentMs = Date.UTC(2026, 11, 14, 1, 0, 0);
  const store = new MemoryStore(() => currentMs);
  const rawHash = hashPassword('shic-secret-pass');
  const env = makeEnv({
    CAMERA_ALWAYS_OPEN: 'false',
    ADMIN_USERNAME: 'shic-admin\r\n',
    ADMIN_PASSWORD_HASH: `${rawHash.slice(0, 80)}\r\n${rawHash.slice(80)}`,
  });
  const adminHandler = createAdminHandler({ store, env, now: () => currentMs });
  const statusHandler = createStatusHandler({ store, env, now: () => currentMs });

  const loginRes = mockRes();
  await adminHandler(
    {
      method: 'POST',
      url: '/api/admin/login',
      headers: { origin: env.SITE_ORIGIN, 'x-forwarded-for': '198.51.100.5' },
      body: JSON.stringify({ username: 'shic-admin', password: 'shic-secret-pass' }),
    },
    loginRes
  );
  assert.equal(loginRes.statusCode, 200);
  const { csrfToken } = loginRes.json();
  assert.ok(csrfToken);
  const cookieHeader = loginRes.headers['set-cookie'].split(';')[0];

  const meRes = mockRes();
  await adminHandler({ method: 'GET', url: '/api/admin/me', headers: { cookie: cookieHeader } }, meRes);
  assert.equal(meRes.statusCode, 200);
  assert.equal(meRes.json().authenticated, true);
  assert.equal(meRes.json().username, 'shic-admin');

  const getSettingsRes = mockRes();
  await adminHandler({ method: 'GET', url: '/api/admin/settings', headers: { cookie: cookieHeader } }, getSettingsRes);
  assert.equal(getSettingsRes.statusCode, 200);
  assert.equal(getSettingsRes.json().open, true);

  // Reject missing/wrong CSRF
  const noCsrfRes = mockRes();
  await adminHandler(
    {
      method: 'PUT',
      url: '/api/admin/settings',
      headers: { origin: env.SITE_ORIGIN, cookie: cookieHeader },
      body: JSON.stringify({ cameraEnabled: false }),
    },
    noCsrfRes
  );
  assert.equal(noCsrfRes.statusCode, 403);

  // Reject invalid time window, invalid calendar date, and unknown keys
  for (const badPayload of [
    { opens: '18:00', closes: '08:00' },
    { closedDates: ['2026-02-30'] },
    { unknownField: true },
  ]) {
    const badRes = mockRes();
    await adminHandler(
      {
        method: 'PUT',
        url: '/api/admin/settings',
        headers: { origin: env.SITE_ORIGIN, cookie: cookieHeader, 'x-admin-csrf': csrfToken },
        body: JSON.stringify(badPayload),
      },
      badRes
    );
    assert.equal(badRes.statusCode, 400);
  }

  // Apply closedDates -> /api/status reports closed_date
  const holidayRes = mockRes();
  await adminHandler(
    {
      method: 'PUT',
      url: '/api/admin/settings',
      headers: { origin: env.SITE_ORIGIN, cookie: cookieHeader, 'x-admin-csrf': csrfToken },
      body: JSON.stringify({ closedDates: ['2026-12-14'] }),
    },
    holidayRes
  );
  assert.equal(holidayRes.statusCode, 200);
  assert.equal(holidayRes.json().open, false);
  assert.equal(holidayRes.json().reason, 'closed_date');

  const statusHoliday = mockRes();
  await statusHandler({ method: 'GET', url: '/api/status', headers: {} }, statusHoliday);
  assert.equal(statusHoliday.json().open, false);
  assert.equal(statusHoliday.json().reason, 'closed_date');

  // Apply cameraEnabled: false -> /api/status reports camera_off
  const camOffRes = mockRes();
  await adminHandler(
    {
      method: 'PUT',
      url: '/api/admin/settings',
      headers: { origin: env.SITE_ORIGIN, cookie: cookieHeader, 'x-admin-csrf': csrfToken },
      body: JSON.stringify({ cameraEnabled: false, closedDates: [] }),
    },
    camOffRes
  );
  assert.equal(camOffRes.statusCode, 200);
  assert.equal(camOffRes.json().reason, 'camera_off');

  const statusCamOff = mockRes();
  await statusHandler({ method: 'GET', url: '/api/status', headers: {} }, statusCamOff);
  assert.equal(statusCamOff.json().open, false);
  assert.equal(statusCamOff.json().reason, 'camera_off');

  // Logout invalidates session
  const logoutRes = mockRes();
  await adminHandler(
    {
      method: 'POST',
      url: '/api/admin/logout',
      headers: { origin: env.SITE_ORIGIN, cookie: cookieHeader, 'x-admin-csrf': csrfToken },
    },
    logoutRes
  );
  assert.equal(logoutRes.statusCode, 200);

  const afterLogout = mockRes();
  await adminHandler({ method: 'GET', url: '/api/admin/settings', headers: { cookie: cookieHeader } }, afterLogout);
  assert.equal(afterLogout.statusCode, 401);
});

test('broadcast settings: validated by the server, handed to the Pi through status, applied revision reported', async () => {
  let currentMs = Date.UTC(2026, 11, 14, 1, 0, 0);
  const store = new MemoryStore(() => currentMs);
  const env = makeEnv({ ADMIN_USERNAME: 'shic-admin', ADMIN_PASSWORD_HASH: hashPassword('shic-secret-pass') });
  const adminHandler = createAdminHandler({ store, env, now: () => currentMs });
  const statusHandler = createStatusHandler({ store, env, now: () => currentMs });
  const deviceHandler = createDeviceFrameHandler({ store, env, now: () => currentMs });

  const loginRes = mockRes();
  await adminHandler(
    {
      method: 'POST',
      url: '/api/admin/login',
      headers: { origin: env.SITE_ORIGIN, 'x-forwarded-for': '198.51.100.9' },
      body: JSON.stringify({ username: 'shic-admin', password: 'shic-secret-pass' }),
    },
    loginRes
  );
  const { csrfToken } = loginRes.json();
  const cookie = loginRes.headers['set-cookie'].split(';')[0];
  const put = async (body) => {
    const res = mockRes();
    await adminHandler(
      {
        method: 'PUT',
        url: '/api/admin/settings',
        headers: { origin: env.SITE_ORIGIN, cookie, 'x-admin-csrf': csrfToken },
        body: JSON.stringify(body),
      },
      res
    );
    return res;
  };
  const status = async () => {
    const res = mockRes();
    await statusHandler({ method: 'GET', url: '/api/status', headers: {} }, res);
    return res.json();
  };

  // Until an admin saves them, revision is 0: the Pi keeps its own settings.
  assert.deepEqual((await status()).broadcast, { height: 720, quality: 70, intervalSeconds: 2, threshold: 3, crop: null, video: false, videoFps: 10, videoKbps: 300, revision: 0 });

  // Out-of-range values, unknown keys, a client-supplied revision and anything address-like are refused.
  for (const bad of [
    { height: 2000 },
    { quality: 10 },
    { intervalSeconds: 0 },
    { threshold: 0 },
    { crop: [0, 0, 5, 50] },
    { crop: [60, 0, 50, 50] },
    { crop: [0, 0, 50] },
    { revision: 5 },
    { video: 'yes' },
    { videoFps: 60 },
    { videoKbps: 5000 },
    { url: 'https://evil.example/' },
    'https://evil.example/',
  ]) {
    assert.equal((await put({ broadcast: bad })).statusCode, 400);
  }
  assert.equal((await status()).broadcast.revision, 0);

  // A real change moves the revision; saving the same values again does not.
  const saved = await put({ broadcast: { height: 480, quality: 60, intervalSeconds: 5, threshold: 4.5, crop: [10, 20, 60, 50] } });
  assert.equal(saved.statusCode, 200);
  const first = saved.json().broadcast;
  assert.equal(first.revision, currentMs);
  assert.deepEqual((await status()).broadcast, { height: 480, quality: 60, intervalSeconds: 5, threshold: 4.5, crop: [10, 20, 60, 50], video: false, videoFps: 10, videoKbps: 300, revision: currentMs });

  currentMs += 60_000;
  const again = await put({ broadcast: { height: 480, quality: 60, intervalSeconds: 5, threshold: 4.5, crop: [10, 20, 60, 50] } });
  assert.equal(again.json().broadcast.revision, first.revision);

  // Other settings can be saved without touching the broadcast part, and the whole picture means "no crop".
  const other = await put({ cooldownSeconds: 10 });
  assert.equal(other.json().broadcast.revision, first.revision);
  const whole = await put({ broadcast: { crop: [0, 0, 100, 100] } });
  assert.equal(whole.json().broadcast.crop, null);
  assert.equal(whole.json().broadcast.revision, currentMs);
  assert.equal(whole.json().broadcast.height, 480);

  // The Pi reports which revision it runs with; the admin screen sees it.
  const upload = mockRes();
  await deviceHandler(
    {
      method: 'POST',
      url: '/api/device/frame',
      headers: { authorization: `Bearer ${env.BREAD_DEVICE_TOKEN}`, 'x-broadcast-applied': String(first.revision) },
      body: SAMPLE_JPEG,
    },
    upload
  );
  assert.equal(upload.statusCode, 200);
  const view = async () => {
    const res = mockRes();
    await adminHandler({ method: 'GET', url: '/api/admin/settings', headers: { cookie } }, res);
    return res.json();
  };
  assert.equal((await view()).device.broadcastApplied, first.revision);
  const beat = mockRes();
  await deviceHandler(
    {
      method: 'POST',
      url: '/api/device/frame?heartbeat=1',
      headers: { authorization: `Bearer ${env.BREAD_DEVICE_TOKEN}`, 'x-broadcast-applied': String(currentMs) },
      body: '{}',
    },
    beat
  );
  assert.equal((await view()).device.broadcastApplied, currentMs);
  assert.equal((await view()).broadcast.revision, currentMs);
});

test('live video prototype: Pi-only upload, admin-only playback, on only when switched on and wanted', async () => {
  let currentMs = Date.UTC(2026, 11, 14, 1, 0, 0);
  const store = new MemoryStore(() => currentMs);
  const env = makeEnv({ ADMIN_USERNAME: 'shic-admin', ADMIN_PASSWORD_HASH: hashPassword('shic-secret-pass') });
  const adminHandler = createAdminHandler({ store, env, now: () => currentMs });
  const segmentHandler = createDeviceSegmentHandler({ store, env, now: () => currentMs });
  const liveHandler = createLiveHandler({ store, env, now: () => currentMs });
  const box = (type, size = 16) => {
    const out = Buffer.alloc(size);
    out.writeUInt32BE(size, 0);
    out.write(type, 4, 'latin1');
    return out;
  };
  const device = async (query, body, headers = {}) => {
    const res = mockRes();
    await segmentHandler(
      { method: 'POST', url: `/api/device/segment?${query}`, headers: { authorization: `Bearer ${env.BREAD_DEVICE_TOKEN}`, ...headers }, body },
      res
    );
    return res;
  };
  const live = async (query, cookie = '') => {
    const res = mockRes();
    await liveHandler({ method: 'GET', url: `/api/live?${query}`, headers: { cookie } }, res);
    return res;
  };

  // Without the device token nothing is accepted; without an admin session nothing is served.
  const noToken = mockRes();
  await segmentHandler({ method: 'POST', url: '/api/device/segment?poll=1', headers: {}, body: '' }, noToken);
  assert.equal(noToken.statusCode, 403);
  assert.equal((await live('meta=1')).statusCode, 401);
  assert.equal((await live('e=5&n=1')).statusCode, 401);

  const loginRes = mockRes();
  await adminHandler(
    {
      method: 'POST',
      url: '/api/admin/login',
      headers: { origin: env.SITE_ORIGIN, 'x-forwarded-for': '198.51.100.11' },
      body: JSON.stringify({ username: 'shic-admin', password: 'shic-secret-pass' }),
    },
    loginRes
  );
  const { csrfToken } = loginRes.json();
  const cookie = loginRes.headers['set-cookie'].split(';')[0];

  // Switched off (the default): an admin looking at the page does not make the Pi encode.
  assert.deepEqual((await live('meta=1', cookie)).json(), { ok: true, enabled: false, live: null, ageMs: null });
  assert.equal((await device('poll=1', '')).json().want, false);

  const saved = mockRes();
  await adminHandler(
    {
      method: 'PUT',
      url: '/api/admin/settings',
      headers: { origin: env.SITE_ORIGIN, cookie, 'x-admin-csrf': csrfToken },
      body: JSON.stringify({ broadcast: { video: true, videoFps: 15, videoKbps: 400 } }),
    },
    saved
  );
  assert.equal(saved.json().broadcast.video, true);
  assert.equal(saved.json().broadcast.videoFps, 15);
  assert.equal(saved.json().broadcast.videoKbps, 400);
  assert.equal(saved.json().broadcast.revision, currentMs);

  // Switched on: looking sets "want" for 15 s.
  assert.equal((await live('meta=1', cookie)).json().enabled, true);
  assert.equal((await device('poll=1', '')).json().want, true);

  // Only real MP4 pieces with plain numbers are stored.
  assert.equal((await device('e=1700&init=1', box('moof'))).statusCode, 400);
  assert.equal((await device('e=1700&n=1', box('ftyp'))).statusCode, 400);
  assert.equal((await device('e=1700&n=abc', box('moof'))).statusCode, 400);
  assert.equal((await device('e=https://evil.example&n=1', box('moof'))).statusCode, 400);
  assert.equal((await device('e=1700&n=1', Buffer.alloc(1024 * 1024 + 1))).statusCode >= 400, true);

  assert.equal((await device('e=1700&init=1', box('ftyp', 32))).statusCode, 200);
  const sent = await device('e=1700&n=3', box('moof', 64), {
    'x-codec': 'avc1.64001f',
    'x-frame-width': '960',
    'x-frame-height': '540',
    'x-fps': '10',
    'x-seg-seconds': '2',
  });
  assert.deepEqual(sent.json(), { ok: true, want: true });

  const meta = (await live('meta=1', cookie)).json();
  assert.deepEqual(meta.live, { epoch: 1700, seq: 3, codec: 'avc1.64001f', width: 960, height: 540, fps: 10, segSeconds: 2, bytes: 64, at: currentMs });
  const init = await live('e=1700&init=1', cookie);
  assert.equal(init.headers['content-type'], 'video/mp4');
  assert.equal(init.headers['cache-control'], 'private, no-store');
  assert.deepEqual(init.buffer(), box('ftyp', 32));
  assert.deepEqual((await live('e=1700&n=3', cookie)).buffer(), box('moof', 64));
  assert.equal((await live('e=1700&n=4', cookie)).statusCode, 404);
  assert.equal((await live('e=1700&n=../x', cookie)).statusCode, 400);
  // A codec string that is not a plain avc1 id is dropped, never echoed.
  await device('e=1700&n=4', box('moof'), { 'x-codec': 'avc1.64001f"; evil' });
  assert.equal((await live('meta=1', cookie)).json().live.codec, '');

  // Nobody looks for 15 s: the Pi is told to stop, and pieces disappear after 30 s.
  currentMs += 16_000;
  assert.equal((await device('poll=1', '')).json().want, false);
  currentMs += 15_000;
  assert.equal((await live('e=1700&n=3', cookie)).statusCode, 404);
});

test('standby: with the site closed the Pi only reports that it waits, and the admin screen is told', async () => {
  let currentMs = Date.UTC(2026, 11, 14, 1, 0, 0);
  const store = new MemoryStore(() => currentMs);
  const env = makeEnv({ ADMIN_USERNAME: 'shic-admin', ADMIN_PASSWORD_HASH: hashPassword('shic-secret-pass') });
  const adminHandler = createAdminHandler({ store, env, now: () => currentMs });
  const deviceHandler = createDeviceFrameHandler({ store, env, now: () => currentMs });

  const loginRes = mockRes();
  await adminHandler(
    {
      method: 'POST',
      url: '/api/admin/login',
      headers: { origin: env.SITE_ORIGIN, 'x-forwarded-for': '198.51.100.9' },
      body: JSON.stringify({ username: 'shic-admin', password: 'shic-secret-pass' }),
    },
    loginRes
  );
  const cookie = loginRes.headers['set-cookie'].split(';')[0];
  const device = async () => {
    const res = mockRes();
    await adminHandler({ method: 'GET', url: '/api/admin/settings', headers: { cookie } }, res);
    return res.json().device;
  };
  const beat = async (headers) => {
    const res = mockRes();
    await deviceHandler({ method: 'POST', url: '/api/device/frame?heartbeat=1', headers, body: '{}' }, res);
    return res;
  };

  assert.equal((await device()).standbyAgeSeconds, null);

  // Needs the device token like every other device call.
  assert.equal((await beat({ authorization: 'Bearer wrong', 'x-camera': 'off' })).statusCode, 403);
  assert.equal((await device()).standbyAgeSeconds, null);

  const ok = await beat({ authorization: `Bearer ${env.BREAD_DEVICE_TOKEN}`, 'x-camera': 'off' });
  assert.deepEqual(ok.json(), { ok: true, heartbeat: true, standby: true });
  currentMs += 120_000;
  const waiting = await device();
  assert.equal(waiting.standbyAgeSeconds, 120);
  assert.equal(waiting.hasFrame, false); // a standby report is not a picture

  currentMs += 900_000; // the Pi went silent: the note expires
  assert.equal((await device()).standbyAgeSeconds, null);
});

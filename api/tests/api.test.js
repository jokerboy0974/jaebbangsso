import assert from 'node:assert/strict';
import test from 'node:test';
import { MemoryStore } from '../_lib/store.js';
import { createDeviceFrameHandler } from '../device/frame.js';
import { createStatusHandler } from '../status.js';
import { createWatchHandler } from '../watch.js';
import { createPauseHandler } from '../pause.js';
import { createFrameHandler } from '../frame.js';
import { createAdminHandler } from '../admin/[...slug].js';
import { hashPassword, verifyPassword } from '../_lib/adminAuth.js';
import { checkViewKey, makeViewKey } from '../_lib/viewKey.js';
import { isOpenNow, nextChangeAt } from '../_lib/policy.js';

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
  assert.equal(okRes.json().bytes, SAMPLE_JPEG.length);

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
  assert.match(freshRes.headers['cache-control'], /s-maxage=4/);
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

test('frame serves only the newest photo, to key holders, without letting browsers keep it', async () => {
  let currentMs = 1_700_000_000_000;
  const store = new MemoryStore(() => currentMs);
  const env = makeEnv();
  const deviceHandler = createDeviceFrameHandler({ store, env, now: () => currentMs });
  const frameHandler = createFrameHandler({ store, env, now: () => currentMs });

  await deviceHandler(
    { method: 'POST', url: '/api/device/frame', headers: { authorization: `Bearer ${env.BREAD_DEVICE_TOKEN}`, 'x-captured-at': String(currentMs - 40) }, body: SAMPLE_JPEG },
    mockRes()
  );

  const hotlinkRes = mockRes();
  await frameHandler({ method: 'GET', url: '/api/frame', headers: { 'sec-fetch-site': 'cross-site' } }, hotlinkRes);
  assert.equal(hotlinkRes.statusCode, 403);

  // Without the key that /api/watch hands out, the photo is not served (the watch limits cannot be skipped).
  const bare = mockRes();
  await frameHandler({ method: 'GET', url: '/api/frame', headers: { 'sec-fetch-site': 'same-origin' } }, bare);
  assert.equal(bare.statusCode, 403);
  assert.equal(bare.json().reason, 'no_ticket');
  assert.equal(bare.headers['cache-control'], 'no-store');
  const forged = mockRes();
  await frameHandler({ method: 'GET', url: `/api/frame?k=${Math.floor(currentMs / 60000)}.${'0'.repeat(32)}`, headers: {} }, forged);
  assert.equal(forged.statusCode, 403);

  const key = makeViewKey(env, currentMs);
  assert.match(key, /^\d+\.[0-9a-f]{32}$/);
  const imgRes = mockRes();
  await frameHandler({ method: 'GET', url: `/api/frame?k=${key}`, headers: { 'sec-fetch-site': 'same-origin' } }, imgRes);
  assert.equal(imgRes.statusCode, 200);
  assert.equal(imgRes.headers['content-type'], 'image/jpeg');
  // Browsers keep nothing; the CDN may share one copy for a single second.
  assert.equal(imgRes.headers['cache-control'], 'public, max-age=0, s-maxage=1');
  assert.equal(imgRes.headers['x-captured-at'], String(currentMs - 40));
  assert.deepEqual(imgRes.buffer(), SAMPLE_JPEG);

  // The key stops working a few minutes later, and one made with another secret never works.
  assert.equal(checkViewKey(env, key, currentMs + 100_000), true);
  assert.equal(checkViewKey(env, key, currentMs + 200_000), false);
  assert.equal(checkViewKey(env, makeViewKey(makeEnv({ WATCH_TOKEN_SECRET: 'other' }), currentMs), currentMs), false);
  assert.equal(checkViewKey(env, makeViewKey(env, currentMs + 120_000), currentMs), false);
  const late = mockRes();
  await createFrameHandler({ store, env, now: () => currentMs + 200_000 })(
    { method: 'GET', url: `/api/frame?k=${key}`, headers: {} },
    late
  );
  assert.equal(late.statusCode, 403);
});

/** A store that counts the commands it is asked to run, by name. */
function countingStore(inner) {
  const counts = { get: 0, mget: 0, set: 0, incr: 0, expire: 0, del: 0 };
  const store = {};
  for (const name of Object.keys(counts)) {
    store[name] = (...args) => {
      counts[name] += 1;
      return inner[name](...args);
    };
  }
  const total = () => Object.values(counts).reduce((sum, n) => sum + n, 0);
  return { store, counts, total };
}

test('one photo a second: sent only while somebody watches, one photo kept, gone seconds later', async () => {
  // 2026-12-14 is a Monday. KST = UTC+9. 10:00 KST.
  let currentMs = Date.UTC(2026, 11, 14, 1, 0, 0);
  const memory = new MemoryStore(() => currentMs);
  const { store, counts, total } = countingStore(memory);
  const env = makeEnv();
  const deps = { store, env, now: () => currentMs };
  const deviceHandler = createDeviceFrameHandler(deps);
  const frameHandler = createFrameHandler(deps);
  const watchHandler = createWatchHandler(deps);
  const statusHandler = createStatusHandler(deps);
  const bearer = { authorization: `Bearer ${env.BREAD_DEVICE_TOKEN}` };
  const jpeg = (mark) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, mark, 0x10, 0x4a, 0x46, 0xff, 0xd9]);
  const device = async (method, url, headers = {}, body) => {
    const res = mockRes();
    await deviceHandler({ method, url, headers: { ...bearer, ...headers }, body }, res);
    return res;
  };
  const frame = async (key) => {
    const res = mockRes();
    await frameHandler({ method: 'GET', url: `/api/frame?k=${key}`, headers: {} }, res);
    return res;
  };
  const watch = async (cookie) => {
    const res = mockRes();
    await watchHandler({ method: 'POST', url: '/api/watch', headers: { origin: env.SITE_ORIGIN, ...(cookie ? { cookie } : {}) }, body: '{}' }, res);
    return res;
  };
  const status = async () => {
    const res = mockRes();
    await statusHandler({ method: 'GET', url: '/api/status', headers: {} }, res);
    return res.json();
  };

  // Asking "does anybody watch?" needs the device token and costs one store read.
  const stranger = mockRes();
  await deviceHandler({ method: 'GET', url: '/api/device/frame', headers: {} }, stranger);
  assert.equal(stranger.statusCode, 403);
  let before = total();
  const idle = await device('GET', '/api/device/frame');
  assert.deepEqual(idle.json(), { ok: true, want: false });
  assert.equal(total() - before, 1);

  // With nobody watching the Pi only says it is alive. No photo exists, yet the site is ready to be watched.
  await device('POST', '/api/device/frame?heartbeat=1', {}, '{}');
  const ready = await status();
  assert.equal(ready.stale, false);
  assert.equal(ready.hasFrame, false);
  assert.equal(await memory.get('jb:photo'), null);

  // A viewer starts: the Pi is told within its next question.
  const started = await watch();
  assert.equal(started.statusCode, 200);
  const key = started.json().viewKey;
  const cookie = started.headers['set-cookie'].split(';')[0];
  assert.equal((await device('GET', '/api/device/frame')).json().want, true);
  assert.equal((await frame(key)).statusCode, 404);       // nothing has arrived yet
  assert.equal((await frame(key)).json().reason, 'no_photo');

  // The Pi sends a photo each second. The site holds exactly one: the newest.
  const first = await device('POST', '/api/device/frame', { 'x-frame-width': '1280', 'x-frame-height': '720' }, jpeg(1));
  assert.deepEqual(first.json(), { ok: true, bytes: 10 });
  currentMs += 1000;
  assert.deepEqual((await frame(key)).buffer(), jpeg(1));
  before = total();
  await device('POST', '/api/device/frame', { 'x-frame-width': '1280', 'x-frame-height': '720' }, jpeg(2));
  assert.equal(total() - before, 1);                       // one store command per photo
  currentMs += 1000;
  assert.deepEqual((await frame(key)).buffer(), jpeg(2));
  const kept = [...memory._map.keys()].filter((name) => name.startsWith('jb:photo') || name.startsWith('jb:frame'));
  assert.deepEqual(kept, ['jb:photo']);
  assert.equal((await status()).hasFrame, true);

  // Requests that arrive together share one store read.
  before = counts.get;
  await frame(key);
  await frame(makeViewKey(env, currentMs));
  await frame(key);
  assert.equal(counts.get - before, 0);

  // While viewers keep asking, the Pi keeps being told; a few seconds after the last request it is not.
  currentMs += 3000;
  await frame(key);
  currentMs += 6000;
  assert.equal((await device('GET', '/api/device/frame')).json().want, true);
  currentMs += 3000;
  assert.equal((await device('GET', '/api/device/frame')).json().want, false);

  // The photo went by itself three seconds after it was sent: nothing is left to serve.
  assert.equal(await memory.get('jb:photo'), null);
  assert.equal((await frame(key)).statusCode, 404);

  // A photo left behind is removed at once when the Pi reports that its camera is off.
  await device('POST', '/api/device/frame', {}, jpeg(3));
  assert.notEqual(await memory.get('jb:photo'), null);
  await device('POST', '/api/device/frame?heartbeat=1', { 'x-camera': 'off' }, '{}');
  assert.equal(await memory.get('jb:photo'), null);

  // A closed site takes no photo and hands none out, whatever key is shown.
  await memory.set('jb:settings', JSON.stringify({ cameraEnabled: false }));
  currentMs += 6000;
  const refused = await device('POST', '/api/device/frame', {}, jpeg(4));
  assert.equal(refused.json().closed, true);
  assert.equal(refused.json().reason, 'camera_off');
  assert.equal(await memory.get('jb:photo'), null);
  assert.equal((await frame(makeViewKey(env, currentMs))).statusCode, 503);
  assert.equal((await watch(cookie)).statusCode, 403);
});

test('daily sending time: counted while photos flow, and once used up nobody can start watching', async () => {
  let currentMs = Date.UTC(2026, 11, 14, 1, 0, 0);
  const store = new MemoryStore(() => currentMs);
  const env = makeEnv();
  await store.set('jb:settings', JSON.stringify({ broadcast: { height: 720, quality: 70, crop: null, dailyMinutes: 5, revision: 1 } }));
  const deps = { store, env, now: () => currentMs };
  const deviceHandler = createDeviceFrameHandler(deps);
  const watchHandler = createWatchHandler(deps);
  const send = async () => {
    const res = mockRes();
    await deviceHandler({ method: 'POST', url: '/api/device/frame', headers: { authorization: `Bearer ${env.BREAD_DEVICE_TOKEN}` }, body: SAMPLE_JPEG }, res);
    currentMs += 1000;
    return res.json();
  };
  const watch = async () => {
    const res = mockRes();
    await watchHandler({ method: 'POST', url: '/api/watch', headers: { origin: env.SITE_ORIGIN }, body: '{}' }, res);
    return res;
  };

  assert.equal((await watch()).statusCode, 200);
  // Five minutes = 300 photos. Every one of them is taken.
  for (let n = 0; n < 300; n += 1) {
    const answer = await send();
    assert.equal(answer.over, undefined, `photo ${n + 1}`);
  }
  assert.equal(await store.get('jb:sent:2026-12-14'), '20');      // counted in units of 15 seconds
  // The next one is refused and not kept, and it stays that way for the rest of the day.
  currentMs += 5000;
  assert.deepEqual(await send(), { ok: true, over: true });
  assert.equal(await store.get('jb:photo'), null);
  assert.deepEqual(await send(), { ok: true, over: true });
  const full = await watch();
  assert.equal(full.statusCode, 429);
  assert.equal(full.json().reason, 'quota');

  // The next day starts from zero.
  currentMs += 24 * 60 * 60 * 1000;
  assert.equal((await watch()).statusCode, 200);
  assert.equal((await send()).over, undefined);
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
  assert.deepEqual((await status()).broadcast, { height: 720, quality: 70, crop: null, dailyMinutes: 45, revision: 0 });

  // Out-of-range values, unknown keys, a client-supplied revision and anything address-like are refused.
  for (const bad of [
    { height: 2000 },
    { quality: 10 },
    { intervalSeconds: 2 },
    { threshold: 3 },
    { dailyMinutes: 2 },
    { dailyMinutes: 600 },
    { crop: [0, 0, 5, 50] },
    { crop: [60, 0, 50, 50] },
    { crop: [0, 0, 50] },
    { revision: 5 },
    { video: true },
    { videoFps: 15 },
    { url: 'https://evil.example/' },
    'https://evil.example/',
  ]) {
    assert.equal((await put({ broadcast: bad })).statusCode, 400);
  }
  assert.equal((await status()).broadcast.revision, 0);

  // A real change moves the revision; saving the same values again does not.
  const saved = await put({ broadcast: { height: 480, quality: 60, crop: [10, 20, 60, 50] } });
  assert.equal(saved.statusCode, 200);
  const first = saved.json().broadcast;
  assert.equal(first.revision, currentMs);
  assert.deepEqual((await status()).broadcast, { height: 480, quality: 60, crop: [10, 20, 60, 50], dailyMinutes: 45, revision: currentMs });

  currentMs += 60_000;
  const again = await put({ broadcast: { height: 480, quality: 60, crop: [10, 20, 60, 50] } });
  assert.equal(again.json().broadcast.revision, first.revision);
  // The daily sending time is the site's own business: changing it gives the Pi nothing new to apply.
  const daily = await put({ broadcast: { dailyMinutes: 30 } });
  assert.equal(daily.json().broadcast.dailyMinutes, 30);
  assert.equal(daily.json().broadcast.revision, first.revision);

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

test('timetable: closed during lessons, open in breaks and the last minutes of a lesson', async () => {
  // 2026-12-14 is a Monday. KST = UTC+9.
  const kst = (h, m, s = 0) => Date.UTC(2026, 11, 14, h - 9, m, s);
  let currentMs = kst(8, 30);
  const store = new MemoryStore(() => currentMs);
  const env = makeEnv({ CAMERA_ALWAYS_OPEN: 'false', ADMIN_USERNAME: 'shic-admin', ADMIN_PASSWORD_HASH: hashPassword('shic-secret-pass') });
  const adminHandler = createAdminHandler({ store, env, now: () => currentMs });
  const statusHandler = createStatusHandler({ store, env, now: () => currentMs });
  const watchHandler = createWatchHandler({ store, env, now: () => currentMs });
  const loginRes = mockRes();
  await adminHandler(
    {
      method: 'POST',
      url: '/api/admin/login',
      headers: { origin: env.SITE_ORIGIN, 'x-forwarded-for': '198.51.100.12' },
      body: JSON.stringify({ username: 'shic-admin', password: 'shic-secret-pass' }),
    },
    loginRes
  );
  const { csrfToken } = loginRes.json();
  const cookie = loginRes.headers['set-cookie'].split(';')[0];
  const save = async (body) => {
    const res = mockRes();
    await adminHandler(
      { method: 'PUT', url: '/api/admin/settings', headers: { origin: env.SITE_ORIGIN, cookie, 'x-admin-csrf': csrfToken }, body: JSON.stringify(body) },
      res
    );
    return res;
  };
  const status = async () => {
    const res = mockRes();
    await statusHandler({ method: 'GET', url: '/api/status', headers: {} }, res);
    return res.json();
  };

  // Off by default; bad tables are refused.
  assert.equal((await status()).open, true);
  assert.equal((await save({ timetable: { enabled: true, periods: [] } })).statusCode, 400);
  assert.equal((await save({ timetable: { periods: [{ start: '09:00', end: '08:50' }] } })).statusCode, 400);
  assert.equal((await save({ timetable: { periods: [{ start: '09:00', end: '09:50' }, { start: '09:40', end: '10:30' }] } })).statusCode, 400);
  assert.equal((await save({ timetable: { periods: [{ start: '09:00', end: '09:50', url: 'http://x' }] } })).statusCode, 400);
  assert.equal((await save({ timetable: { leadMinutes: 45 } })).statusCode, 400);

  const saved = await save({
    timetable: { enabled: true, leadMinutes: 5, periods: [{ start: '10:00', end: '10:50' }, { start: '09:00', end: '09:50' }] },
  });
  assert.equal(saved.statusCode, 200);
  assert.deepEqual(saved.json().timetable.periods, [{ start: '09:00', end: '09:50' }, { start: '10:00', end: '10:50' }]);

  // 08:30 before the first lesson: open, and the next change is 09:00 sharp.
  let now = await status();
  assert.equal(now.open, true);
  assert.equal(now.nextChangeAt, kst(9, 0));
  assert.equal(now.serverNow, currentMs);

  // 09:10 in class: closed (camera device off), nobody gets watch time, reopening at 09:45.
  currentMs = kst(9, 10, 20);
  now = await status();
  assert.equal(now.open, false);
  assert.equal(now.reason, 'in_class');
  assert.equal(now.nextChangeAt, kst(9, 45));
  const refused = mockRes();
  await watchHandler({ method: 'POST', url: '/api/watch', headers: { origin: env.SITE_ORIGIN }, body: '{}' }, refused);
  assert.equal(refused.statusCode, 403);
  assert.equal(refused.json().reason, 'in_class');

  // 09:44:59 still closed, 09:45 open (5 minutes before the end), break 09:50~10:00 open, 10:00 closed again.
  const policy = saved.json().policy;
  assert.equal(isOpenNow(policy, new Date(kst(9, 44, 59))).open, false);
  assert.equal(isOpenNow(policy, new Date(kst(9, 45))).open, true);
  assert.equal(isOpenNow(policy, new Date(kst(9, 55))).open, true);
  assert.equal(nextChangeAt(policy, new Date(kst(9, 55))), kst(10, 0));
  assert.equal(isOpenNow(policy, new Date(kst(10, 0))).reason, 'in_class');
  // After the last lesson it stays open until closing time; the next change is past 17:00.
  assert.equal(isOpenNow(policy, new Date(kst(12, 0))).open, true);
  assert.equal(nextChangeAt(policy, new Date(kst(12, 0))), kst(17, 1));
  // The camera power switch and holidays still win.
  assert.equal(isOpenNow({ ...policy, cameraEnabled: false }, new Date(kst(9, 55))).reason, 'camera_off');
  // Sunday: nothing changes within the horizon.
  assert.equal(nextChangeAt(policy, new Date(Date.UTC(2026, 11, 13, 1, 0)), 120), null);
});

test('school only: watch time is granted by network address or position, never by anything else the page sends', async () => {
  const currentMs = Date.UTC(2026, 11, 14, 1, 0, 0);
  const store = new MemoryStore(() => currentMs);
  const env = makeEnv({ ADMIN_USERNAME: 'shic-admin', ADMIN_PASSWORD_HASH: hashPassword('shic-secret-pass') });
  const adminHandler = createAdminHandler({ store, env, now: () => currentMs });
  const watchHandler = createWatchHandler({ store, env, now: () => currentMs });
  const statusHandler = createStatusHandler({ store, env, now: () => currentMs });
  const deviceHandler = createDeviceFrameHandler({ store, env, now: () => currentMs });
  await deviceHandler(
    { method: 'POST', url: '/api/device/frame', headers: { authorization: `Bearer ${env.BREAD_DEVICE_TOKEN}` }, body: SAMPLE_JPEG },
    mockRes()
  );
  const loginRes = mockRes();
  await adminHandler(
    {
      method: 'POST',
      url: '/api/admin/login',
      headers: { origin: env.SITE_ORIGIN, 'x-forwarded-for': '203.0.113.7' },
      body: JSON.stringify({ username: 'shic-admin', password: 'shic-secret-pass' }),
    },
    loginRes
  );
  const { csrfToken } = loginRes.json();
  const cookie = loginRes.headers['set-cookie'].split(';')[0];
  const save = async (body) => {
    const res = mockRes();
    await adminHandler(
      { method: 'PUT', url: '/api/admin/settings', headers: { origin: env.SITE_ORIGIN, cookie, 'x-admin-csrf': csrfToken }, body: JSON.stringify(body) },
      res
    );
    return res;
  };
  const watch = async (address, body = '{}') => {
    const res = mockRes();
    await watchHandler(
      { method: 'POST', url: '/api/watch', headers: { origin: env.SITE_ORIGIN, 'x-real-ip': address, 'x-forwarded-for': address }, body },
      res
    );
    return res;
  };

  // The admin screen is told which address its own request came from, to register it.
  const settings = mockRes();
  await adminHandler({ method: 'GET', url: '/api/admin/settings', headers: { cookie, 'x-real-ip': '203.0.113.7' } }, settings);
  assert.equal(settings.json().yourAddress, '203.0.113.7');
  assert.equal(settings.json().access.mode, 'off');

  // Off: anybody. The watch answer carries the key for pictures and video.
  const open = await watch('198.51.100.50');
  assert.equal(open.statusCode, 200);
  assert.equal(checkViewKey(env, open.json().viewKey, currentMs), true);

  // It cannot be switched on with nothing registered (nobody could watch), and only addresses are accepted.
  assert.equal((await save({ access: { mode: 'network' } })).statusCode, 400);
  assert.equal((await save({ access: { mode: 'network', networks: ['https://evil.example'] } })).statusCode, 400);
  assert.equal((await save({ access: { mode: 'network', networks: ['10.0.0.0/8'] } })).statusCode, 400);
  assert.equal((await save({ access: { mode: 'everyone', networks: ['203.0.113.7'] } })).statusCode, 400);
  assert.equal((await save({ access: { mode: 'network_or_location', lat: 137, lng: 127 } })).statusCode, 400);

  // Network only.
  assert.equal((await save({ access: { mode: 'network', networks: ['203.0.113.7', '198.51.100.0/24'] } })).statusCode, 200);
  const publicStatus = mockRes();
  await statusHandler({ method: 'GET', url: '/api/status', headers: {} }, publicStatus);
  assert.deepEqual(publicStatus.json().access, { mode: 'network' });       // the addresses are not published
  assert.equal(JSON.stringify(publicStatus.json()).includes('203.0.113'), false);
  assert.equal((await watch('203.0.113.7')).statusCode, 200);
  assert.equal((await watch('198.51.100.200')).statusCode, 200);
  const outside = await watch('192.0.2.44');
  assert.equal(outside.statusCode, 403);
  assert.deepEqual([outside.json().reason, outside.json().needLocation, 'viewKey' in outside.json()], ['outside', false, false]);
  // A position does not help in this mode.
  assert.equal((await watch('192.0.2.44', JSON.stringify({ lat: 37.5, lng: 127.0 }))).statusCode, 403);

  // Network or position (school at 37.5, 127.0, 500 m).
  assert.equal((await save({ access: { mode: 'network_or_location', lat: 37.5, lng: 127.0, radiusM: 500 } })).statusCode, 200);
  const ask = await watch('192.0.2.44');
  assert.equal(ask.statusCode, 403);
  assert.equal(ask.json().needLocation, true);
  assert.equal((await watch('192.0.2.44', JSON.stringify({ lat: 37.5021, lng: 127.0012, accuracy: 30 }))).statusCode, 200);
  const far = await watch('192.0.2.45', JSON.stringify({ lat: 37.52, lng: 127.0, accuracy: 30 }));
  assert.equal(far.statusCode, 403);
  assert.equal(far.json().needLocation, false);
  // A huge claimed inaccuracy does not widen the circle beyond 300 m.
  assert.equal((await watch('192.0.2.46', JSON.stringify({ lat: 37.52, lng: 127.0, accuracy: 50000 }))).statusCode, 403);
  // Anything other than a position is still refused.
  assert.equal((await watch('192.0.2.47', JSON.stringify({ lat: 37.5, lng: 127.0, url: 'http://x' }))).statusCode, 400);
  assert.equal((await watch('192.0.2.47', JSON.stringify({ lat: '37.5', lng: 127.0 }))).statusCode, 400);
  assert.equal((await watch('192.0.2.47', JSON.stringify({ cameraUrl: 'http://x' }))).statusCode, 400);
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

test('idle cost and reopening: one store command per beat and per status, and a waiting Pi counts as connected', async () => {
  // 2026-12-14 is a Monday. 10:00 KST, inside a lesson (09:00~10:40, open from 10:35).
  let currentMs = Date.UTC(2026, 11, 14, 1, 0, 0);
  const memory = new MemoryStore(() => currentMs);
  const { store, counts, total } = countingStore(memory);
  const env = makeEnv({ CAMERA_ALWAYS_OPEN: 'false' });
  const deps = { store, env, now: () => currentMs };
  const deviceHandler = createDeviceFrameHandler(deps);
  const statusHandler = createStatusHandler(deps);
  const bearer = { authorization: `Bearer ${env.BREAD_DEVICE_TOKEN}` };
  const beat = async (headers = {}) => {
    const res = mockRes();
    await deviceHandler({ method: 'POST', url: '/api/device/frame?heartbeat=1', headers: { ...bearer, ...headers }, body: '{}' }, res);
    return res;
  };
  const status = async () => {
    const res = mockRes();
    await statusHandler({ method: 'GET', url: '/api/status', headers: {} }, res);
    return res.json();
  };
  await memory.set('jb:settings', JSON.stringify({
    timetable: { enabled: true, leadMinutes: 5, periods: [{ start: '09:00', end: '10:40' }] },
  }));

  // Status reads settings, the Pi's summary and its waiting note with one command.
  let before = total();
  const closed = await status();
  assert.equal(closed.reason, 'in_class');
  assert.equal(total() - before, 1);
  assert.equal(counts.mget, 1);

  // While closed the Pi says "waiting" every five minutes: one command each, after the first.
  await beat({ 'x-camera': 'off' });
  currentMs += 300_000;
  before = total();
  await beat({ 'x-camera': 'off' });
  assert.equal(total() - before, 1);

  // 10:35: the site opens. The Pi has not sent a normal beat yet, but its waiting note (10:33) is
  // recent, so visitors are not told that the camera is disconnected.
  currentMs = Date.UTC(2026, 11, 14, 1, 33, 0);
  await beat({ 'x-camera': 'off' });
  currentMs = Date.UTC(2026, 11, 14, 1, 35, 2);
  const reopened = await status();
  assert.equal(reopened.open, true);
  assert.equal(reopened.stale, false);
  assert.equal(reopened.hasFrame, false);

  // Normal beats: the first one of a fresh function copy reads the summary once, later ones only write.
  await beat();
  before = total();
  currentMs += 30_000;
  await beat();
  assert.equal(total() - before, 1);
  assert.equal((await status()).stale, false);

  // A Pi that went silent is reported as disconnected once both signs are old.
  currentMs += 400_000;
  assert.equal((await status()).stale, true);
});

test('a broken cookie does not fail the request', async () => {
  const currentMs = Date.UTC(2026, 11, 14, 1, 0, 0);
  const store = new MemoryStore(() => currentMs);
  const env = makeEnv();
  const watchHandler = createWatchHandler({ store, env, now: () => currentMs });
  const res = mockRes();
  await watchHandler({ method: 'POST', url: '/api/watch', headers: { origin: env.SITE_ORIGIN, cookie: 'jb_vid=%E0%A4%A; other=1' }, body: '{}' }, res);
  assert.equal(res.statusCode, 200);
});

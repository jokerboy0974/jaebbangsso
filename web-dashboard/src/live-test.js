// H.264 영상의 관리자 전용 시험 화면(수치 확인용). 학생 화면의 재생기는 shopfront.js 에 있다.
// 받는 곳은 같은 사이트의 /api/live 하나뿐이고, 번호(정수)만 보낸다. 주소를 입력받거나 저장하지 않는다.
const $ = (selector) => document.querySelector(selector);
const video = $('#liveVideo');
const stateText = $('#liveState');
const POLL_MS = 2000;          // 조각 길이와 같다
const STALE_MS = 8000;         // 이보다 오래 새 조각이 없으면 "기다리는 중"

const Source = window.ManagedMediaSource || window.MediaSource;
let stopped = false;
let epoch = null;              // 지금 재생 중인 인코딩 회차
let media = null;
let buffer = null;
let queue = [];                // 붙이기를 기다리는 조각
let nextSeq = 0;
let busy = false;
let pieces = 0;
let totalBytes = 0;
let firstAt = 0;
let lastMeta = null;
let skipped = 0;               // 받으려 했는데 이미 지워졌거나 올라오지 않은 조각
let stalls = 0;                // 재생이 받아 둔 영상을 다 써서 멈춘 횟수
let playing = false;

video.addEventListener('playing', () => { playing = true; });
video.addEventListener('waiting', () => { if (playing) { stalls += 1; playing = false; } });

function say(text, kind = 'wait') {
  stateText.textContent = text;
  stateText.dataset.kind = kind;
}

async function getJson(url) {
  const response = await fetch(url, { cache: 'no-store', credentials: 'same-origin' });
  const data = await response.json().catch(() => ({}));
  return { status: response.status, data };
}

async function getBytes(url) {
  const response = await fetch(url, { cache: 'no-store', credentials: 'same-origin' });
  if (!response.ok) return null;
  return new Uint8Array(await response.arrayBuffer());
}

function pump() {
  if (!buffer || buffer.updating || !queue.length) return;
  try {
    buffer.appendBuffer(queue.shift());
  } catch (error) {
    say(`영상을 붙이지 못했습니다. (${error.name})`, 'error');
    reset();
  }
}

function trim() {
  if (!buffer || buffer.updating || !video.buffered.length) return;
  const end = video.buffered.end(video.buffered.length - 1);
  const start = video.buffered.start(0);
  if (end - video.currentTime > 6) video.currentTime = end - 2.5;        // 너무 뒤처지면 따라잡는다
  if (video.currentTime - start > 30) {
    try { buffer.remove(start, video.currentTime - 10); } catch {}
  }
}

function reset() {
  epoch = null;
  buffer = null;
  queue = [];
  if (media && media.readyState === 'open') {
    try { media.endOfStream(); } catch {}
  }
  media = null;
}

async function open(meta) {
  reset();
  const type = `video/mp4; codecs="${/^avc1\.[0-9a-f]{6}$/.test(meta.codec) ? meta.codec : 'avc1.64001f'}"`;
  if (!Source || !Source.isTypeSupported(type)) {
    say('이 브라우저는 이 재생 방식(Media Source)을 지원하지 않습니다.', 'error');
    stopped = true;
    return false;
  }
  const mine = new Source();
  media = mine;
  video.disableRemotePlayback = true;
  video.src = URL.createObjectURL(mine);
  await new Promise((resolve) => mine.addEventListener('sourceopen', resolve, { once: true }));
  if (media !== mine) return false;
  buffer = mine.addSourceBuffer(type);
  buffer.mode = 'sequence';
  buffer.addEventListener('updateend', () => { trim(); pump(); });
  const init = await getBytes(`/api/live?e=${meta.epoch}&init=1`);
  if (!init || media !== mine) { reset(); return false; }
  queue.push(init);
  epoch = meta.epoch;
  nextSeq = meta.seq;            // 가장 새 조각부터 본다
  pump();
  $('#statMode').textContent = window.ManagedMediaSource ? 'ManagedMediaSource' : 'MediaSource';
  return true;
}

function showStats(meta, ageMs) {
  $('#statVideo').textContent = `${meta.width}×${meta.height} · ${meta.fps} FPS · ${meta.codec || '?'}`;
  $('#statPiece').textContent = `${(meta.bytes / 1024).toFixed(1)} KB / ${meta.segSeconds}초 (${Math.round((meta.bytes * 8) / meta.segSeconds / 1000)} kbps)`;
  if (pieces > 1) {
    const seconds = pieces * meta.segSeconds;
    $('#statRate').textContent = `${Math.round((totalBytes * 8) / seconds / 1000)} kbps (${pieces}조각)`;
  }
  $('#statTotal').textContent = `${(totalBytes / 1024 / 1024).toFixed(2)} MB`;
  $('#statGaps').textContent = `빠진 조각 ${skipped}개 · 재생 멈춤 ${stalls}회`;
  if (video.buffered.length) {
    const behind = video.buffered.end(video.buffered.length - 1) - video.currentTime;
    $('#statDelay').textContent = `약 ${(meta.segSeconds + ageMs / 1000 + Math.max(0, behind)).toFixed(1)}초`;
  }
}

async function tick() {
  if (stopped || busy || document.hidden) return;
  busy = true;
  try {
    const { status, data } = await getJson('/api/live?meta=1');
    if (status === 401) { say('관리자 로그인이 필요합니다. 관리 화면에서 로그인한 뒤 다시 여세요.', 'error'); stopped = true; return; }
    if (!data.ok) { say('사이트에 닿지 못했습니다. 잠시 뒤 다시 시도합니다.', 'error'); return; }
    if (!data.enabled) { say('영상이 꺼져 있습니다. 관리 화면의 송출 설정에서 켠 뒤, 파이가 가져갈 때까지(최대 1분) 기다리세요.'); reset(); return; }
    const meta = data.live;
    if (data.over) { say('오늘 영상 시간을 모두 썼습니다. 학생 화면은 사진으로 보입니다. 관리 화면에서 하루 영상 시간을 늘릴 수 있습니다.'); reset(); return; }
    if (!meta || data.ageMs > STALE_MS) { say('파이가 영상을 보내기를 기다리는 중입니다(보통 10초 안쪽).'); return; }
    lastMeta = meta;
    if (meta.epoch !== epoch && !(await open(meta))) return;
    while (nextSeq <= meta.seq && !stopped) {
      const bytes = await getBytes(`/api/live?e=${meta.epoch}&n=${nextSeq}`);
      nextSeq += 1;
      if (!bytes) { skipped += 1; continue; }   // 이미 지워졌거나 올라오지 않은 조각은 건너뛴다
      queue.push(bytes);
      pieces += 1;
      totalBytes += bytes.length;
      if (!firstAt) firstAt = performance.now();
      pump();
    }
    video.play().catch(() => {});
    say('영상 받는 중', 'ok');
    showStats(meta, data.ageMs);
  } catch {
    say('사이트에 닿지 못했습니다. 잠시 뒤 다시 시도합니다.', 'error');
  } finally {
    busy = false;
  }
}

$('#stopBtn').addEventListener('click', () => {
  stopped = !stopped;
  $('#stopBtn').textContent = stopped ? '다시 받기' : '받기 멈춤';
  if (stopped) { reset(); say('받기를 멈췄습니다. 파이는 약 15초 뒤 영상 만들기를 멈춥니다.'); }
  else tick();
});

setInterval(tick, POLL_MS);
tick();

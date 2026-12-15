/* 재빵소 가게 앞 화면.
   플레이어는 학교 Wi-Fi 안에서 쓰던 방문자 화면(booth/jaebbangso.py)의 것을 옮겼다.
   화면 사진·영상 주소는 같은 사이트의 정해진 경로(/api/frame, /api/live)뿐이다. 주소를 입력하거나 저장하는 곳이 없다.
   서버가 시청권과 함께 주는 열쇠(몇 분짜리)와 번호만 그 경로에 붙인다. 열쇠와 위치는 이 화면의 메모리에만 둔다.
   브라우저 저장소에 아무것도 남기지 않는다. */
const $ = (selector) => document.querySelector(selector);
const stockCard = $('#stockCard'), vendingMap = $('#vendingMap');
const cameraSection = $('#cameraSection'), toggleCameraBtn = $('#toggleCameraBtn');
const player = $('#player'), image = $('#liveImg'), video = $('#liveVideo');
const sampleBadge = $('#sampleBadge'), freshBadge = $('#freshBadge');
const offlinePreview = location.protocol === 'file:';

function formatAge(capturedAt, baseAge) {
  if (Number.isFinite(baseAge)) return baseAge <= 3 ? '방금 확인' : `${baseAge}초 전 확인`;
  if (!capturedAt) return '확인 시각 대기 중';
  const sec = Math.max(0, Math.floor((Date.now() - capturedAt) / 1000));
  return sec <= 3 ? '방금 확인' : `${sec}초 전 확인`;
}

function renderVendingMap(inventory) {
  vendingMap.replaceChildren();
  if (!inventory || !Array.isArray(inventory.rows) || inventory.rows.length === 0) {
    vendingMap.hidden = true;
    return;
  }
  for (const row of inventory.rows) {
    const rowEl = document.createElement('div');
    const colCount = row.slots.length >= 8 ? 'cols-8' : 'cols-4';
    rowEl.className = `vending-row ${colCount}`;

    const floorEl = document.createElement('span');
    floorEl.className = 'vending-floor';
    floorEl.textContent = `${row.floor}단`;
    rowEl.appendChild(floorEl);

    for (const slot of row.slots) {
      const cell = document.createElement('div');
      cell.className = slot.occupied ? 'slot-cell occupied' : 'slot-cell';
      cell.textContent = slot.occupied ? `${slot.id} 빵` : slot.id;
      cell.setAttribute('aria-label', `${slot.id}번 칸 ${slot.occupied ? '빵 있음' : '비어 있음'}`);
      rowEl.appendChild(cell);
    }
    vendingMap.appendChild(rowEl);
  }
  vendingMap.hidden = false;
}

function renderInventory(status) {
  if (!status) return;
  if (!status.open) {
    stockCard.dataset.status = 'closed';
    if (status.reason === 'camera_off') {
      $('#stockPill').textContent = '카메라 꺼짐';
      $('#stockHeadline').textContent = '관리자가 카메라를 잠시 꺼 두었어요';
      $('#stockMeta').textContent = '운영 재개 후 다시 확인할 수 있어요.';
    } else if (status.reason === 'in_class') {
      $('#stockPill').textContent = '수업 중';
      $('#stockHeadline').textContent = '수업 시간에는 카메라를 꺼 두어요';
      $('#stockMeta').textContent = Number.isFinite(status.nextChangeAt)
        ? `${hhmm(status.nextChangeAt)}에 다시 열려요. 쉬는 시간과 점심시간에 볼 수 있어요.`
        : '쉬는 시간과 점심시간에 볼 수 있어요.';
    } else if (status.reason === 'closed_date') {
      $('#stockPill').textContent = '휴교일';
      $('#stockHeadline').textContent = '오늘은 휴교일이라 운영하지 않아요';
      $('#stockMeta').textContent = '다음 등교일 평일 운영 시간에 다시 열립니다.';
    } else {
      $('#stockPill').textContent = '운영 종료';
      $('#stockHeadline').textContent = '지금은 자판기 운영 시간이 아니에요';
      $('#stockMeta').textContent = `평일 ${status.policy?.opens || '08:00'} ~ ${status.policy?.closes || '17:00'}에 현황과 카메라가 열립니다.`;
    }
    vendingMap.hidden = true;
    return;
  }
  const ageText = formatAge(status.capturedAt, status.ageSeconds);
  if (status.stale || !status.hasFrame) {
    stockCard.dataset.status = 'stale';
    $('#stockPill').textContent = '연결 대기 중';
    $('#stockHeadline').textContent = '카메라 신호를 기다리고 있어요';
    $('#stockMeta').textContent = status.capturedAt
      ? `마지막 확인: ${new Date(status.capturedAt).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}`
      : '자판기 앞 라즈베리 파이가 연결되면 바로 알려 드려요.';
    renderVendingMap(status.inventory);
    return;
  }

  const inv = status.inventory;
  if (inv && typeof inv.filledCount === 'number') {
    if (inv.available) {
      stockCard.dataset.status = 'available';
      $('#stockPill').textContent = '빵 있음';
      $('#stockHeadline').textContent = `빵 있어요! (약 ${inv.filledCount}칸 남음)`;
      $('#stockMeta').textContent = `${ageText} · 주황색으로 표시된 칸에 빵이 보여요.`;
    } else {
      stockCard.dataset.status = 'empty';
      $('#stockPill').textContent = '품절 가능';
      $('#stockHeadline').textContent = '지금은 빈 칸으로 보여요';
      $('#stockMeta').textContent = `${ageText} · 빛 반사일 수 있으니 카메라로 한 번 더 확인해 보세요.`;
    }
    renderVendingMap(inv);
  } else {
    stockCard.dataset.status = 'available';
    $('#stockPill').textContent = '카메라 연결됨';
    $('#stockHeadline').textContent = '지금 실시간 화면을 볼 수 있어요';
    $('#stockMeta').textContent = `${ageText} · 오른쪽 버튼을 눌러 자판기 안쪽을 바로 확인하세요.`;
    vendingMap.hidden = true;
  }
}

// ── 플레이어 ──
const line = (body) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const ICONS = {
  play: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6.5" y="5" width="4" height="14" rx="1"/><rect x="13.5" y="5" width="4" height="14" rx="1"/></svg>',
  retry: line('<path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5"/>'),
  spin: '<svg class="spinner" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 3a9 9 0 1 0 9 9" /></svg>',
  clock: line('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>'),
  cameraOff: line('<rect x="3" y="6.5" width="13" height="11.5" rx="2.5"/><path d="m16 10 5-3v10.5l-5-3M4 4l16 16"/>'),
  expand: line('<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>'),
  shrink: line('<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>'),
};

// act: 가운데 버튼과 왼쪽 아래 버튼이 하는 일. 없으면 누를 수 없다.
const VIEWS = {
  idle:       { tone: 'ok',   icon: 'play',      act: 'start', title: '실시간 재빵소 확인하기', titleEmoji: '👀', text: '실시간 시청 시작' },
  connecting: { tone: 'ok',   icon: 'spin',                    text: '연결 중', emoji: '📡' },
  live:       {               icon: 'pause',     act: 'pause' },
  paused:     {               icon: 'play',      act: 'resume' },
  ended:      { tone: 'warn', icon: 'count',                   text: '시청 시간 종료', emoji: '⏰' },
  daily:      { tone: 'off',  icon: 'clock',                   text: '시청 제한 한도 도달', emoji: '🌙' },
  camera_off: { tone: 'off',  icon: 'cameraOff',               text: '카메라 꺼짐', emoji: '😴' },
  in_class:   { tone: 'off',  icon: 'cameraOff',               text: '수업 시간에는 꺼 두어요', emoji: '📚' },
  outside:    { tone: 'off',  icon: 'retry',     act: 'start', text: '학교 안에서만 볼 수 있어요', emoji: '🏫' },
  closed:     { tone: 'off',  icon: 'clock',                   text: '운영 시간 아님', emoji: '🌙' },
  holiday:    { tone: 'off',  icon: 'clock',                   text: '오늘은 쉬는 날', emoji: '🏖️' },
  offline:    { tone: 'bad',  icon: 'retry',     act: 'start', text: '카메라 연결 끊김', emoji: '🔌' },
  error:      { tone: 'bad',  icon: 'retry',     act: 'start', text: '서비스 오류', emoji: '🛠️' },
};
const LABELS = { start: '실시간 시청 시작', pause: '일시 정지', resume: '다시 보기' };
// 문구 뒤에 꾸밈 이모티콘을 붙인다. 문구와 이모티콘은 모두 이 파일에 적힌 고정 값이다.
const decorate = (text, emoji) => (emoji ? `${text} <span class="emoji" aria-hidden="true">${emoji}</span>` : text);

// 간판: 플레이어 상태에 맞춰 바뀐다.
const SIGNS = {
  idle: ['개업 준비중', '현황 확인 전'],
  connecting: ['준비중', '창문 여는 중'],
  live: ['영업중', '지금 보고 있어요'],
  paused: ['잠시 외출', '화면 갱신을 멈췄어요'],
  ended: ['시청 종료', '잠시 쉬어 가요'],
  daily: ['시청 종료', '오늘 시간을 다 썼어요'],
  camera_off: ['영업 종료', '카메라가 꺼져 있어요'],
  in_class: ['수업 중', '쉬는 시간에 열려요'],
  outside: ['잠깐 쉬어요', '학교 안에서만 열려요'],
  closed: ['영업 종료', '운영 시간이 아니에요'],
  holiday: ['영업 종료', '오늘은 쉬는 날이에요'],
  offline: ['잠깐 쉬어요', '카메라 연결 확인 중'],
  error: ['잠깐 쉬어요', '카메라 연결 확인 중'],
};

let limits = { watchSeconds: 60, cooldownSeconds: 30, dailySeconds: 300 };
let pollIntervalMs = 2000;
let view = 'connecting';      // 처음에는 서버에 상태를 묻는 중
let known = false;            // 상태 응답을 한 번이라도 받았는가
let ticket = null;            // { granted, remaining, at, cooldown } 시청권. at 은 remaining 을 받아 적은 때(performance.now)
let cooldownEndsAt = 0;       // 다시 볼 수 있게 되는 때
let daily = null;             // { left, at } 오늘 남은 초. 한 번도 재생하지 않았으면 모른다(null)
let pauseSent = null;         // 서버에 "멈춤"을 알리는 중이면 그 요청
let seen = null;              // { age, at } 카메라가 마지막으로 확인된 때
let detail = '';              // 안내 문구 아래에 덧붙이는 한 줄
let generation = 0;           // 화면 받기 번호. 바뀌면 이전 응답은 버린다
let busy = false, opening = false, pending = false, statusBusy = false;
let pollTimer = 0, connectTimer = 0, pollingFor = -1;
let statusFails = 0, pollFails = 0;
let loadedSeq = 0, wantSeq = 0;
let viewKey = '', viewKeyAt = 0;   // 사진·영상을 받을 때 붙이는 열쇠와 받은 때. 서버가 시청권과 함께 준다
let renewing = false;
let videoOn = false;               // 관리자가 영상 송출을 켜 두었는가
let changeAt = 0, changeDue = 0;   // 다음에 열리거나 닫히는 시각(서버 시각 / 이 기기 시계로 옮긴 값)
let place = null;                  // { lat, lng, accuracy, at } 학교 안인지 확인할 때만 쓰는 위치
const KEY_RE = /^\d{1,12}\.[0-9a-f]{32}$/;
const KEY_RENEW = 80000;           // 열쇠는 2~3분 동안만 통한다. 그 전에 새로 받는다
const PLACE_KEEP = 5 * 60 * 1000;
// started: 이 화면에서 한 번이라도 재생했는가. 그 전에는 하단 바가 없다.
let started = false, hideTimer = 0, swingTimer = 0, lastPointer = '', tapWasVisible = false;
let shownView = null, shownIcon = null, shownFull = null, shownDetail = null, shownSign = null;
const HIDE_AFTER = 3000;
const CONNECT_TIMEOUT = 8000;
const MIN_GRANT_SECONDS = 5;  // 하루 남은 시간이 이보다 적으면 서버가 새로 열어 주지 않는다
const IDLE_REFRESH = 10000;

const now = () => performance.now();
const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
const words = (seconds) => {
  const minutes = Math.floor(seconds / 60), rest = seconds % 60;
  if (!minutes) return `${rest}초`;
  return rest ? `${minutes}분 ${rest}초` : `${minutes}분`;
};
const short = (seconds) => (seconds < 120 ? `${seconds}초` : words(seconds));   // 60초, 30초는 초로 적는다
const hhmm = (ms) => new Date(ms).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
// 시간은 서버가 알려 준 값에서, 화면을 받는 동안에만 줄여 센다. 일시 정지 중에는 서버도 화면도 세지 않는다.
const running = () => view === 'live' || opening;
const runningFor = (since) => (running() ? Math.max(0, (now() - since) / 1000) : 0);
const remainingNow = () => (ticket ? Math.max(0, ticket.remaining - runningFor(ticket.at)) : 0);
const cooldownNow = () => (ticket ? 0 : Math.max(0, (cooldownEndsAt - now()) / 1000));
const dailyNow = () => (daily === null ? null : Math.max(0, daily.left - runningFor(daily.at)));
const dailyUsedUp = () => daily !== null && dailyNow() < MIN_GRANT_SECONDS;
const validSeq = (seq) => Number.isSafeInteger(seq) && seq > 0;

function replay(element, name = 'swap') {
  element.classList.remove(name);
  void element.offsetWidth;
  element.classList.add(name);
}

// ── 하단 바 ──
function wake() {
  if (!started) return;
  player.classList.add('show-controls');
  clearTimeout(hideTimer);
  hideTimer = setTimeout(sleep, HIDE_AFTER);
}
function sleep() {
  clearTimeout(hideTimer);
  player.classList.remove('show-controls');
}

// ── 화면 그리기 ──
function renderSign() {
  let [title, sub] = SIGNS[view] || SIGNS.idle;
  if (view === 'live') sub = `${videoShown ? '실시간 영상' : formatAge(null, seenAge())} · ${Math.ceil(remainingNow())}초 남음`;
  const key = `${title}|${sub}`;
  if (shownSign === key) return;
  shownSign = key;
  $('#signTitle').textContent = title;
  $('#signSub').textContent = sub;
}

function seenAge() {
  return seen ? Math.max(0, Math.floor(seen.age + (now() - seen.at) / 1000)) : NaN;
}

function render() {
  const info = VIEWS[view];
  const changed = shownView !== view;
  const onVideo = view === 'live' || view === 'paused';
  player.dataset.state = view;
  player.classList.toggle('is-streaming', onVideo);
  player.classList.toggle('is-paused', view === 'paused');
  player.classList.toggle('has-started', started);
  $('#pauseVeil').setAttribute('aria-hidden', String(view !== 'paused'));
  $('#surface').setAttribute('aria-label', LABELS[info.act] || '');

  if (!onVideo && changed) {
    const stage = $('#stage'), action = $('#stageAction');
    stage.dataset.tone = info.tone;
    stage.dataset.state = view;
    action.innerHTML = info.icon === 'count' ? '<b></b>' : ICONS[info.icon];
    action.disabled = !info.act;
    if (info.act) {
      action.removeAttribute('aria-hidden');
      action.setAttribute('aria-label', info.icon === 'retry' ? '다시 시도' : LABELS[info.act]);
    } else {
      action.setAttribute('aria-hidden', 'true');
      action.removeAttribute('aria-label');
    }
    const title = $('#stageTitle');
    title.innerHTML = decorate(info.title || '', info.titleEmoji);
    title.hidden = !info.title;
    $('#stageText').innerHTML = decorate(info.text, info.emoji);
    replay(stage);
  }
  // 끝·대기에서는 다시 볼 수 있을 때까지 남은 초를 둥근 표시 안에 센다.
  if (view === 'ended') $('#stageAction').firstElementChild.textContent = Math.ceil(cooldownNow());
  // 안내 문구 아래 한 줄. 서버가 준 값은 글자로만 넣는다.
  const shownLine = onVideo ? '' : detail;
  if (shownDetail !== shownLine) {
    $('#stageDetail').textContent = shownLine;
    $('#stageDetail').hidden = !shownLine;
    shownDetail = shownLine;
  }

  if (changed) {
    const board = $('#signBoard');
    replay(board, 'swing');
    clearTimeout(swingTimer);
    swingTimer = setTimeout(() => board.classList.remove('swing'), 850);
  }
  renderSign();

  // 왼쪽 아래 버튼: 재생 / 일시 정지 / 다시 시도
  const main = $('#mainBtn');
  const icon = pending ? 'spin' : ['play', 'pause', 'retry', 'spin'].includes(info.icon) ? info.icon : 'play';
  if (shownIcon !== icon) {
    main.innerHTML = ICONS[icon];
    if (shownIcon !== null) replay(main);
    shownIcon = icon;
  }
  main.setAttribute('aria-label', info.act ? (info.icon === 'retry' ? '다시 시도' : LABELS[info.act]) : LABELS.start);
  main.disabled = !info.act || pending;

  // 시간 표시와 남은 시간 막대. 막대는 오른쪽 끝에서부터 줄어든다.
  const noTimer = !known || !['idle', 'connecting', 'live', 'paused', 'ended'].includes(view);
  const span = ticket ? ticket.granted : limits.watchSeconds;
  const left = view === 'ended' ? 0 : ticket ? remainingNow() : span;
  const pill = $('#timePill');
  pill.hidden = noTimer;
  pill.textContent = view === 'ended' ? `${clock(Math.ceil(cooldownNow()))} 후 다시 보기` : `${clock(Math.ceil(left))} / ${clock(Math.ceil(span))}`;
  const track = $('#track');
  track.classList.toggle('is-off', noTimer);
  $('#trackFill').style.width = `${span ? Math.min(100, (left / span) * 100) : 0}%`;
  track.setAttribute('aria-valuemax', String(Math.ceil(span)));
  track.setAttribute('aria-valuenow', String(Math.ceil(left)));
  track.setAttribute('aria-valuetext', `${words(Math.ceil(left))} 남음, 전체 ${words(Math.ceil(span))}`);

  // 크게 보기
  const full = Boolean(document.fullscreenElement);
  const fullscreen = $('#fullscreenBtn');
  fullscreen.hidden = !player.requestFullscreen;
  fullscreen.disabled = !onVideo && !full;
  if (shownFull !== full) {
    fullscreen.innerHTML = full ? ICONS.shrink : ICONS.expand;
    fullscreen.setAttribute('aria-label', full ? '작게 보기' : '크게 보기');
    shownFull = full;
  }

  // 사진이 언제 것인지: 변화가 있을 때만 새 사진이 오므로, 카메라가 마지막으로 확인된 때를 적는다.
  const fresh = view !== 'live' ? '' : videoShown ? '실시간 영상' : seen ? formatAge(null, seenAge()) : '';
  if (freshBadge.textContent !== fresh) freshBadge.textContent = fresh;
  freshBadge.hidden = !fresh;

  const today = dailyNow();
  $('#dailyLabel').textContent = today === null ? `한 번에 ${short(limits.watchSeconds)} · 하루 ${words(limits.dailySeconds)}까지` : '오늘 남은 시간';
  $('#statDaily').textContent = today === null ? '' : words(Math.ceil(today));
  shownView = view;
}
function setView(next, note = '') { view = next; detail = note; render(); }

// ── 서버와 주고받기 ──
async function api(path, options) {
  const response = await fetch(path, Object.assign({ cache: 'no-store', credentials: 'same-origin' }, options));
  let data = null;
  try { data = await response.json(); } catch {}
  return { ok: response.ok, data };
}
// 시청권을 청한다. 보내는 내용은 없거나, 학교 안 확인을 위해 방금 잰 위치(숫자)뿐이다.
function askWatch() {
  const here = place && now() - place.at < PLACE_KEEP ? { lat: place.lat, lng: place.lng, accuracy: place.accuracy } : {};
  return api('/api/watch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(here) });
}
function locate() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) { resolve(null); return; }
    navigator.geolocation.getCurrentPosition(
      (found) => {
        const { latitude, longitude, accuracy } = found.coords;
        resolve(Number.isFinite(latitude) && Number.isFinite(longitude)
          ? { lat: latitude, lng: longitude, accuracy: Number.isFinite(accuracy) ? accuracy : 0, at: now() } : null);
      },
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 },
    );
  });
}
const wantsPlace = (result) => Boolean(result && !result.ok && result.data && result.data.reason === 'outside' && result.data.needLocation);

// 화면 받기를 멈추기 직전에 부른다: 지금까지 센 시간을 굳힌다. 이 뒤로는 다시 볼 때까지 줄지 않는다.
function holdTicket() {
  const at = now();
  if (ticket) { ticket.remaining = remainingNow(); ticket.at = at; }
  if (daily) daily = { left: dailyNow(), at };
}

// 서버에 "멈췄다"고 알린다. 서버는 이때부터 시청 시간을 세지 않고, 남은 시간을 정확한 값으로 돌려준다.
// 화면을 떠나는 중에도 보내지도록 keepalive 를 쓴다. 보내는 내용은 없다.
function tellPause() {
  if (offlinePreview || !ticket) return;
  const mine = generation;
  const sent = (async () => {
    let result = null;
    try { result = await api('/api/pause', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: '{}' }); } catch {}
    if (pauseSent === sent) pauseSent = null;
    if (mine !== generation || running() || busy || !result || !result.ok || !result.data) return;   // 그 사이 다시 보기 시작했으면 버린다
    const data = result.data, at = now();
    if (ticket && data.remainingSeconds > 0) { ticket.remaining = data.remainingSeconds; ticket.at = at; }
    if (Number.isFinite(data.remainingDailySeconds)) daily = { left: Math.max(0, data.remainingDailySeconds), at };
    render();
  })();
  pauseSent = sent;
}

// 서버가 닫혀 있다고 하면 그 까닭에 맞는 화면 이름을, 열려 있으면 '' 를 돌려준다.
function closedView(reason) {
  if (reason === 'camera_off') return 'camera_off';
  if (reason === 'in_class') return 'in_class';
  if (reason === 'closed_date') return 'holiday';
  return 'closed';
}
function closedLine(next, policy) {
  if (next === 'camera_off') return '관리자가 카메라를 잠시 꺼 두었어요.';
  if (next === 'holiday') return '다음 등교일에 다시 열려요.';
  if (next === 'in_class') return changeAt ? `${hhmm(changeAt)}에 다시 열려요.` : '쉬는 시간과 점심시간에 열려요.';
  const opens = (policy && policy.opens) || '08:00', closes = (policy && policy.closes) || '17:00';
  return `운영 시간 ${opens} ~ ${closes}`;
}
function offlineLine(status) {
  const last = status && (status.lastSeenAt || status.capturedAt);
  return last ? `마지막 확인 ${hhmm(last)} · 카메라가 다시 연결되면 볼 수 있어요.` : '카메라가 연결되면 바로 볼 수 있어요.';
}

// 상태 응답에서 화면과 상관없이 늘 받아 두는 것들.
function noteStatus(status) {
  known = true;
  const policy = status.policy || {};
  const pick = (value, fallback) => (Number.isFinite(value) && value > 0 ? value : fallback);
  limits = {
    watchSeconds: pick(policy.watchSeconds, limits.watchSeconds),
    cooldownSeconds: pick(policy.cooldownSeconds, limits.cooldownSeconds),
    dailySeconds: pick(policy.dailySeconds, limits.dailySeconds),
  };
  pollIntervalMs = Math.min(10000, Math.max(1000, pick(policy.pollIntervalMs, pollIntervalMs)));
  seen = Number.isFinite(status.ageSeconds) ? { age: status.ageSeconds, at: now() } : null;
  videoOn = Boolean(status.broadcast && status.broadcast.video);
  const timed = Number.isFinite(status.nextChangeAt) && Number.isFinite(status.serverNow) && status.nextChangeAt > status.serverNow;
  changeAt = timed ? status.nextChangeAt : 0;
  changeDue = timed ? Date.now() + (status.nextChangeAt - status.serverNow) : 0;
  sampleBadge.hidden = !status.sample;
  renderInventory(status);
}

async function refreshStatus() {
  if (statusBusy || offlinePreview) return;
  statusBusy = true;
  let result = null;
  try { result = await api('/api/status'); } catch {}
  statusBusy = false;
  if (result && result.ok && result.data) { statusFails = 0; applyStatus(result.data); return; }
  statusFails += 1;
  if (!known) {
    stockCard.dataset.status = 'stale';
    $('#stockPill').textContent = '연결 대기';
    $('#stockHeadline').textContent = '서버 상태를 아직 불러오지 못했어요';
    $('#stockMeta').textContent = '잠시 뒤 [현황 새로고침]을 눌러 다시 확인해 보세요.';
  }
  // 화면을 보는 중에는 따로 상태를 확인하고 있으므로 여기서는 화면을 바꾸지 않는다.
  if ((statusFails >= 2 || !known) && !opening && !busy && view !== 'live' && view !== 'paused') setView('error', '잠시 뒤에 다시 시도해 주세요.');
}

function applyStatus(status) {
  noteStatus(status);
  if (view === 'live' || view === 'paused' || opening || busy) { render(); return; }
  if (!status.open) { const next = closedView(status.reason); setView(next, closedLine(next, status.policy)); return; }
  if (cooldownNow() > 0) { setView('ended'); return; }
  if (!ticket && dailyUsedUp()) { setView('daily', '내일 다시 볼 수 있어요.'); return; }
  if (!status.hasFrame || status.stale) { setView('offline', offlineLine(status)); return; }
  if (view === 'outside') { render(); return; }      // 다시 시도를 누를 때까지 안내를 둔다
  setView('idle');
}

function refuse(result) {
  const data = result && result.data;
  const reason = data && data.reason;
  leaveFullscreen();
  if (reason === 'cooldown') {
    dropTicket();
    cooldownEndsAt = now() + (Number(data.retryAfterSeconds) || limits.cooldownSeconds) * 1000;
    if (Number.isFinite(data.remainingDailySeconds)) daily = { left: Math.max(0, data.remainingDailySeconds), at: now() };
    dropImage();
    setView('ended');
  } else if (reason === 'daily_limit') {
    dropTicket();
    daily = { left: 0, at: now() };
    dropImage();
    setView('daily', '내일 다시 볼 수 있어요.');
  } else if (reason === 'outside') {
    const hadPlace = Boolean(place);
    place = null;
    dropTicket();
    dropImage();
    setView('outside', data.noPlace ? '위치 확인을 허용하거나 학교 Wi-Fi에 연결한 뒤 다시 눌러 주세요.'
      : hadPlace ? '학교 밖으로 확인됐어요. 학교 Wi-Fi에 연결하면 볼 수 있어요.' : '학교 Wi-Fi에 연결한 뒤 다시 눌러 주세요.');
  } else if (reason === 'camera_off' || reason === 'closed_date' || reason === 'closed_hours' || reason === 'in_class') {
    const next = closedView(reason);
    dropImage();
    setView(next, closedLine(next, null));
    refreshStatus();
  } else {
    dropImage();
    setView('error', '잠시 뒤에 다시 시도해 주세요.');
  }
}

function acceptTicket(data) {
  const at = now();
  const remaining = Number.isFinite(data.remainingSeconds) && data.remainingSeconds > 0 ? data.remainingSeconds : limits.watchSeconds;
  const granted = Number.isFinite(data.grantedSeconds) && data.grantedSeconds > 0 ? data.grantedSeconds : limits.watchSeconds;
  const cooldown = Number.isFinite(data.cooldownSeconds) && data.cooldownSeconds >= 0 ? data.cooldownSeconds : limits.cooldownSeconds;
  ticket = { granted: Math.max(granted, remaining), remaining, at, cooldown };
  daily = Number.isFinite(data.remainingDailySeconds) ? { left: Math.max(0, data.remainingDailySeconds), at } : null;
  if (Number.isFinite(data.pollIntervalMs)) pollIntervalMs = Math.min(10000, Math.max(1000, data.pollIntervalMs));
  viewKey = typeof data.viewKey === 'string' && KEY_RE.test(data.viewKey) ? data.viewKey : '';
  viewKeyAt = at;
}
function dropTicket() { ticket = null; viewKey = ''; }

// 오래 보는 동안에는 열쇠가 끊기기 전에 새로 받는다. 서버는 같은 시청을 이어 줄 뿐 시간을 더 주지 않는다.
async function renewKey(mine) {
  if (renewing) return;
  renewing = true;
  let result = null;
  try { result = await askWatch(); } catch {}
  renewing = false;
  const granted = Boolean(result && result.ok && result.data);
  if (mine !== generation || view !== 'live') { if (granted && !running()) tellPause(); return; }   // 그 사이 멈췄으면 서버에도 멈춤을 다시 알린다
  if (granted) { acceptTicket(result.data); return; }
  if (result && result.data && result.data.reason) { holdTicket(); closeFrames(); refuse(result); return; }
  viewKeyAt = now() - KEY_RENEW + 15000;           // 연결 문제: 15초 뒤에 다시 시도한다
}

// ── 화면 받기 ──
async function start() {
  if (busy || opening) return;
  if (offlinePreview) { setView('error', '배포된 사이트에서 이용해 주세요.'); return; }
  const resuming = view === 'paused';
  busy = true;
  if (resuming) { pending = true; render(); } else setView('connecting');
  let result = null;
  if (pauseSent) await pauseSent;                  // 앞서 보낸 "멈춤"이 서버에 닿은 뒤에 다시 시작한다
  try { result = await askWatch(); } catch {}
  if (wantsPlace(result)) {                        // 학교 Wi-Fi가 아니다: 위치로 학교 안인지 확인한다
    if (!resuming) { detail = '학교 안인지 확인하는 중이에요. 위치 사용을 허용해 주세요.'; render(); }
    place = await locate();
    if (place) { try { result = await askWatch(); } catch { result = null; } }
    else result = { ok: false, data: { reason: 'outside', noPlace: true } };
  }
  busy = false;
  const granted = Boolean(result && result.ok && result.data);
  if (granted) acceptTicket(result.data);
  if (document.hidden || cameraSection.hidden) {   // 기다리는 사이 화면을 떠났으면 열지 않는다
    pending = false;
    if (resuming) render(); else setView('idle');
    if (granted) tellPause();                      // 서버는 이미 세기 시작했으므로 멈췄다고 알린다
    return;
  }
  if (granted) { openFrames(); return; }
  pending = false;
  refuse(result);
}

function openFrames() {
  opening = true;
  pollFails = 0;
  const mine = ++generation;
  wantSeq = 0;
  clearInterval(pollTimer);
  clearTimeout(connectTimer);
  connectTimer = setTimeout(() => { if (mine === generation && opening) framesFailed(); }, CONNECT_TIMEOUT);
  pollTimer = setInterval(poll, pollIntervalMs);
  poll();
}

function goLive() {
  opening = false;
  pending = false;
  clearTimeout(connectTimer);
  started = true;
  stopVideo();                 // 멈췄다 다시 보는 것이면 가장 새 사진부터 보이고, 영상은 새로 잇는다
  setView('live');
  wake();
  startVideo();
}

// 새 화면 받기를 멈춘다. 이미 떠 있는 사진은 그대로 둔다.
function closeFrames() {
  generation += 1;
  opening = false;
  pending = false;
  wantSeq = 0;
  clearTimeout(connectTimer);
  clearInterval(pollTimer);
  haltVideo();
}

// 떠 있던 사진과 영상을 지운다. 일시 정지가 아닌 까닭으로 닫힐 때 쓴다.
function dropImage() {
  image.removeAttribute('src');
  loadedSeq = 0;
  stopVideo();
}

// 사진은 먼저 따로 받아 두고, 다 받으면 화면의 것과 바꾼다. 주소는 서버가 준 번호만 붙인 고정 경로다.
function loadFrame(seq, mine) {
  if (!validSeq(seq) || seq === wantSeq) return;
  wantSeq = seq;
  const buffer = new Image();
  buffer.decoding = 'async';
  buffer.onload = () => {
    if (mine !== generation || seq !== wantSeq) return;
    wantSeq = 0;
    image.src = buffer.src;
    loadedSeq = seq;
    if (opening) goLive();
  };
  buffer.onerror = () => {
    if (mine !== generation || seq !== wantSeq) return;
    wantSeq = 0;
    if (opening) framesFailed();
  };
  buffer.src = `/api/frame?v=${encodeURIComponent(seq)}&k=${encodeURIComponent(viewKey)}`;
}

// 화면이 열리지 않았다. 까닭(카메라 꺼짐, 연결 끊김 등)을 서버에 물어본다.
async function framesFailed() {
  const resuming = view === 'paused';
  holdTicket();
  closeFrames();
  tellPause();                               // 화면이 나오지 않는 동안에는 시간을 쓰지 않는다
  if (resuming) { render(); return; }        // 멈춘 화면으로 두고, 다시 보기를 누르면 이어진다
  leaveFullscreen();
  busy = true;
  let result = null;
  try { result = await api('/api/status'); } catch {}
  busy = false;
  const status = result && result.ok && result.data;
  if (status) noteStatus(status);
  if (status && !status.open) { const next = closedView(status.reason); setView(next, closedLine(next, status.policy)); }
  else if (status && (!status.hasFrame || status.stale)) setView('offline', offlineLine(status));
  else setView('error', '화면을 불러오지 못했어요. 잠시 뒤에 다시 시도해 주세요.');
}

function pause() {
  if (view !== 'live') return;
  holdTicket();
  closeFrames();
  setView('paused');
  tellPause();
}

function leaveFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
}

// 보는 동안 정해진 간격으로: 새 사진이 있는지, 카메라가 꺼지거나 끊기지 않았는지 확인한다.
async function poll() {
  if (!(view === 'live' || opening) || pollingFor === generation) return;
  const mine = generation;
  pollingFor = mine;
  let result = null;
  try { result = await api('/api/status'); } catch {}
  if (pollingFor === mine) pollingFor = -1;
  if (mine !== generation) return;
  if (!result || !result.ok || !result.data) {
    if (++pollFails >= 3) { holdTicket(); closeFrames(); leaveFullscreen(); dropImage(); setView('error', '잠시 뒤에 다시 시도해 주세요.'); tellPause(); }
    return;
  }
  pollFails = 0;
  const status = result.data;
  noteStatus(status);
  if (!status.open) {
    const next = closedView(status.reason);
    holdTicket(); closeFrames(); leaveFullscreen(); dropImage();
    setView(next, closedLine(next, status.policy));
    tellPause();
    return;
  }
  if (!status.hasFrame || status.stale) {
    holdTicket(); closeFrames(); leaveFullscreen(); dropImage();
    setView('offline', offlineLine(status));
    tellPause();
    return;
  }
  if (view === 'live' && now() - viewKeyAt > KEY_RENEW) renewKey(mine);
  if (view === 'live') { if (videoOn) startVideo(); else stopVideo(); }
  // 영상이 나오는 동안에는 사진을 받지 않는다(데이터 절약). 영상이 끊기면 다음 확인 때부터 다시 받는다.
  if (status.frameSeq !== loadedSeq) { if (opening || !videoShown) loadFrame(status.frameSeq, mine); }
  else if (opening && image.naturalWidth > 0) goLive();
  render();
}

// ── 영상(H.264) ──
// 관리자가 영상 송출을 켜 두었고 브라우저가 지원하면, 사진 위에 영상을 겹쳐 보여 준다.
// 받는 곳은 같은 사이트의 /api/live 하나뿐이고, 서버가 준 번호와 열쇠만 붙인다.
// 영상이 오지 않거나(하루 한도, 파이 준비 중) 재생이 안 되면 아래의 사진이 그대로 보인다.
const MediaSourceKind = window.ManagedMediaSource || window.MediaSource;
const VIDEO_POLL = 2000;          // 조각 길이와 같다
const VIDEO_STALE = 8000;
const PIECE_BLOCK = 30;           // 서버가 조각 열쇠를 나누는 단위
const PIECE_KEY_RE = /^[0-9a-f]{24}$/;
let videoRun = 0, videoTimer = 0, videoBusy = false, videoShown = false, videoBroken = false, videoFails = 0, videoStall = 0;
let videoEpoch = null, videoMedia = null, videoBuffer = null, videoQueue = [], videoNext = 0, videoUrl = '';

function showVideo(on) {
  if (videoShown === on) return;
  videoShown = on;
  player.classList.toggle('has-video', on);
}

function resetVideo() {
  videoEpoch = null;
  videoBuffer = null;
  videoQueue = [];
  if (videoMedia && videoMedia.readyState === 'open') { try { videoMedia.endOfStream(); } catch {} }
  videoMedia = null;
  if (videoUrl) { URL.revokeObjectURL(videoUrl); videoUrl = ''; }
  if (video.hasAttribute('src')) { video.removeAttribute('src'); try { video.load(); } catch {} }
}

// 받기만 멈춘다. 마지막 장면은 그대로 둔다(일시 정지).
function haltVideo() {
  videoRun += 1;
  clearInterval(videoTimer);
  clearTimeout(videoStall);
  videoTimer = 0;
  videoBusy = false;
  try { video.pause(); } catch {}
}

function stopVideo() {
  haltVideo();
  showVideo(false);
  resetVideo();
}

function startVideo() {
  if (videoTimer || !videoOn || videoBroken || !MediaSourceKind || view !== 'live') return;
  videoTimer = setInterval(videoTick, VIDEO_POLL);
  videoTick();
}

async function getPiece(query) {
  const response = await fetch(`/api/live?${query}`, { credentials: 'omit' });
  return response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
}

function pumpVideo() {
  if (!videoBuffer || videoBuffer.updating || !videoQueue.length) return;
  try { videoBuffer.appendBuffer(videoQueue.shift()); } catch { videoFailed(); }
}

function trimVideo() {
  if (!videoBuffer || videoBuffer.updating || !video.buffered.length) return;
  const end = video.buffered.end(video.buffered.length - 1), start = video.buffered.start(0);
  if (end - video.currentTime > 6) video.currentTime = end - 2.5;         // 너무 뒤처지면 따라잡는다
  if (video.currentTime - start > 30) { try { videoBuffer.remove(start, video.currentTime - 10); } catch {} }
}

// 재생이 안 된다: 사진으로 돌아간다. 거듭 안 되면 이 화면에서는 영상을 더 시도하지 않는다.
function videoFailed() {
  videoFails += 1;
  if (videoFails >= 3) videoBroken = true;
  const again = !videoBroken && view === 'live';
  stopVideo();
  if (again) startVideo();
}

async function openVideo(meta, keys, mine) {
  resetVideo();
  const type = `video/mp4; codecs="${/^avc1\.[0-9a-f]{6}$/.test(meta.codec) ? meta.codec : 'avc1.64001f'}"`;
  if (!MediaSourceKind.isTypeSupported(type)) { videoBroken = true; return false; }
  const media = new MediaSourceKind();
  videoMedia = media;
  video.disableRemotePlayback = true;
  videoUrl = URL.createObjectURL(media);
  video.src = videoUrl;
  const opened = await new Promise((resolve) => {
    media.addEventListener('sourceopen', () => resolve(true), { once: true });
    setTimeout(() => resolve(false), 5000);
  });
  if (mine !== videoRun || videoMedia !== media) return false;
  if (!opened) { videoFailed(); return false; }
  try { videoBuffer = media.addSourceBuffer(type); } catch { videoFailed(); return false; }
  videoBuffer.mode = 'sequence';
  videoBuffer.addEventListener('updateend', () => { trimVideo(); pumpVideo(); });
  const init = await getPiece(`e=${meta.epoch}&init=1&k=${keys.init}`);
  if (mine !== videoRun || videoMedia !== media) return false;
  if (!init) { resetVideo(); return false; }
  videoQueue.push(init);
  videoEpoch = meta.epoch;
  videoNext = meta.seq;          // 가장 새 조각부터 본다
  pumpVideo();
  return true;
}

async function videoTick() {
  if (videoBusy || view !== 'live' || !viewKey) return;
  const mine = videoRun;
  videoBusy = true;
  try {
    const response = await fetch(`/api/live?meta=1&k=${encodeURIComponent(viewKey)}`, { cache: 'no-store', credentials: 'omit' });
    if (mine !== videoRun) return;
    if (response.status === 401) { viewKeyAt = 0; return; }               // 열쇠가 낡았다: 다음 확인 때 새로 받는다
    const data = response.ok ? await response.json() : null;
    if (mine !== videoRun || !data || !data.ok) return;
    const meta = data.live, keys = data.keys;
    const usable = data.enabled && !data.over && meta && data.ageMs <= VIDEO_STALE && keys
      && Number.isSafeInteger(meta.epoch) && Number.isSafeInteger(meta.seq) && Number.isSafeInteger(keys.block)
      && PIECE_KEY_RE.test(keys.init) && PIECE_KEY_RE.test(keys.piece);
    if (!usable) { showVideo(false); return; }                            // 영상이 없다: 사진을 보여 준다
    if (meta.epoch !== videoEpoch && !(await openVideo(meta, keys, mine))) return;
    if (meta.seq - videoNext > 4) videoNext = meta.seq - 1;               // 많이 밀렸으면 건너뛴다
    while (videoNext <= meta.seq && mine === videoRun) {
      const n = videoNext, block = Math.floor(n / PIECE_BLOCK);
      videoNext += 1;
      const key = block === keys.block ? keys.piece : block === keys.block - 1 && PIECE_KEY_RE.test(keys.previous) ? keys.previous : '';
      if (!key) continue;
      const bytes = await getPiece(`e=${meta.epoch}&n=${n}&k=${key}`);
      if (mine !== videoRun) return;
      if (!bytes) continue;                                               // 이미 지워졌으면 건너뛴다
      videoQueue.push(bytes);
      pumpVideo();
    }
    video.play().catch(() => {});
  } catch {} finally {
    if (mine === videoRun) videoBusy = false;
  }
}

video.addEventListener('playing', () => {
  clearTimeout(videoStall);
  if (view === 'live' && videoMedia) { videoFails = 0; showVideo(true); render(); }
});
// 받아 둔 영상을 다 써서 멈췄다: 5초 넘게 이어지면 사진으로 돌아간다. 다시 재생되면 영상이 돌아온다.
video.addEventListener('waiting', () => {
  clearTimeout(videoStall);
  videoStall = setTimeout(() => { showVideo(false); render(); }, 5000);
});
video.addEventListener('error', () => { if (videoMedia) videoFailed(); });


// 시청권 시간이 다 됐다. 쉬는 시간을 센다.
function endTicket() {
  holdTicket();
  cooldownEndsAt = now() + ticket.cooldown * 1000;
  dropTicket();
  if (busy) return;                               // 서버에 묻는 중이면 그 답을 따른다
  if (!['idle', 'connecting', 'live', 'paused'].includes(view)) return;
  closeFrames();
  leaveFullscreen();
  dropImage();
  if (cooldownNow() > 0) setView('ended'); else afterCooldown();
}
function afterCooldown() {
  if (dailyUsedUp()) setView('daily', '내일 다시 볼 수 있어요.'); else setView('idle');
  refreshStatus();
}

function act() {
  const action = VIEWS[view].act;
  if (action === 'start' || action === 'resume') start();
  else if (action === 'pause') pause();
}

// 화면을 떠나면(다른 탭, 다른 앱, 페이지 이동, 카메라 창 닫기) 새 화면 받기를 멈춘다.
function leave() {
  if (view === 'live') pause();
  else if (opening) {
    const resuming = view === 'paused';
    holdTicket();
    closeFrames();
    if (resuming) render(); else setView('idle');
    tellPause();
  }
}

// ── 가게 앞 화면과 잇기 ──
function initStatus() {
  if (offlinePreview) {
    stockCard.dataset.status = 'stale';
    $('#stockPill').textContent = '미리보기 모드';
    $('#stockHeadline').textContent = '배포된 사이트에서 현황을 볼 수 있어요';
    $('#stockMeta').textContent = '로컬 HTML 파일에서는 서버 현황을 불러오지 못합니다.';
    setView('error', '배포된 사이트에서 이용해 주세요.');
    return;
  }
  refreshStatus();
}

function setCameraOpen(open) {
  cameraSection.hidden = !open;
  toggleCameraBtn.setAttribute('aria-expanded', String(open));
  toggleCameraBtn.textContent = open ? '카메라 창문 닫기' : '📷 카메라로 직접 보기';
  if (!open) { leaveFullscreen(); leave(); return; }
  // 버튼을 눌러 창을 열었으면 바로 재생한다.
  if (!busy && !opening && (view === 'idle' || view === 'paused' || (view === 'connecting' && !offlinePreview))) start();
  else render();
}

// ── 이벤트 ──
toggleCameraBtn.addEventListener('click', () => setCameraOpen(cameraSection.hidden));
$('#refreshStatusBtn').addEventListener('click', initStatus);

$('#stageAction').addEventListener('click', act);
$('#mainBtn').addEventListener('click', act);
// 화면을 눌렀을 때: 마우스는 재생/일시 정지. 터치는 먼저 바를 띄우고, 떠 있으면 숨긴다.
$('#surface').addEventListener('pointerdown', () => { tapWasVisible = player.classList.contains('show-controls'); });
$('#surface').addEventListener('click', () => {
  if (view === 'live' && lastPointer === 'touch') { if (tapWasVisible) sleep(); return; }
  act();
});
player.addEventListener('pointermove', (event) => { if (event.pointerType === 'mouse') wake(); });
player.addEventListener('pointerdown', (event) => { lastPointer = event.pointerType; wake(); });
player.addEventListener('pointerleave', (event) => { if (event.pointerType === 'mouse') sleep(); });
player.addEventListener('keydown', () => { lastPointer = ''; wake(); });
player.addEventListener('focusin', wake);

document.addEventListener('visibilitychange', () => {
  if (document.hidden) leave();
  else if (view !== 'live' && view !== 'paused') refreshStatus();
});
window.addEventListener('pagehide', leave);
window.addEventListener('pageshow', (event) => { if (event.persisted) refreshStatus(); });

$('#fullscreenBtn').addEventListener('click', async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else if (player.requestFullscreen) await player.requestFullscreen();
  } catch {}
});
document.addEventListener('fullscreenchange', render);

// ── 시계 ──
setInterval(() => {
  if (ticket && remainingNow() <= 0) endTicket();
  else if (view === 'ended' && cooldownNow() <= 0) afterCooldown();
  // 열리거나 닫히는 시각이 지났으면(수업 시작·쉬는 시간 등) 상태를 다시 묻는다. 보는 중에는 따로 확인하고 있다.
  if (changeDue && Date.now() > changeDue + 1500 && !document.hidden) {
    changeDue = 0;
    if (view !== 'live' && view !== 'paused' && !opening && !busy) refreshStatus();
  }
  render();
}, 250);
// 카메라 창을 열어 둔 채 기다리는 동안에는 상태가 바뀌었는지 가끔 확인한다.
setInterval(() => {
  if (!document.hidden && !cameraSection.hidden && view !== 'live' && view !== 'paused' && !opening && !busy) refreshStatus();
}, IDLE_REFRESH);

render();
initStatus();

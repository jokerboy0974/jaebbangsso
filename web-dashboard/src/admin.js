const $ = (selector) => document.querySelector(selector);

const loginSection = $('#loginSection');
const dashboardSection = $('#dashboardSection');
const notConfiguredBanner = $('#notConfiguredBanner');
const envOverrideBanner = $('#envOverrideBanner');
const loginForm = $('#loginForm');
const settingsForm = $('#settingsForm');
const loginStatus = $('#loginStatus');
const saveStatus = $('#saveStatus');
const usernameInput = $('#adminUsername');
const passwordInput = $('#adminPassword');
const togglePasswordBtn = $('#togglePasswordBtn');
const cameraEnabledInput = $('#cameraEnabled');
const cameraEnabledLabel = $('#cameraEnabledLabel');
const opensInput = $('#opensTime');
const closesInput = $('#closesTime');
const closedDateInput = $('#closedDateInput');
const closedDatesList = $('#closedDatesList');
const watchSecondsInput = $('#watchSecondsInput');
const dailySecondsInput = $('#dailySecondsInput');
const cooldownSecondsInput = $('#cooldownSecondsInput');

const bcHeightInput = $('#bcHeight');
const bcQualityInput = $('#bcQuality');
const bcCropWhole = $('#bcCropWhole');
const bcDailyInput = $('#bcDaily');
const bcEstimate = $('#bcEstimate');
const cropLoadBtn = $('#cropLoadBtn');
const ttEnabledInput = $('#ttEnabled');
const ttLeadInput = $('#ttLead');
const ttList = $('#ttList');
const ttError = $('#ttError');
const acModeInput = $('#acMode');
const acNetInput = $('#acNetInput');
const acNetList = $('#acNetList');
const acNetError = $('#acNetError');
const acLatInput = $('#acLat');
const acLngInput = $('#acLng');
const acRadiusInput = $('#acRadius');
const cropInputs = [$('#bcCropLeft'), $('#bcCropTop'), $('#bcCropWidth'), $('#bcCropHeight')];
const cropGrid = $('#cropGrid');
const cropError = $('#cropError');
const cropPreview = $('#cropPreview');
const cropImage = $('#cropImage');
const cropBox = $('#cropBox');
const cropHint = $('#cropHint');
const broadcastAppliedText = $('#broadcastAppliedText');

let csrfToken = '';
let photoIsWhole = false;     // 지금 보이는 사진이 카메라 화면 전체인지(그래야 그 위에서 영역을 고를 수 있다)
let currentClosedDates = [];
let currentPolicyExtras = { staleSeconds: 90, pollIntervalMs: 2000 };

/* --- Accessible post-interaction validation & ARIA sync --- */
const linkError = (el, shown) => {
  const errorId = el.dataset?.error;
  if (!errorId) return;
  const ids = (el.getAttribute('aria-describedby') || '')
    .split(/\s+/)
    .filter((id) => id && id !== errorId);
  if (shown) ids.push(errorId);
  if (ids.length) el.setAttribute('aria-describedby', ids.join(' '));
  else el.removeAttribute('aria-describedby');
};

const announcer = document.createElement('div');
announcer.setAttribute('aria-live', 'polite');
announcer.classList.add('visually-hidden');
document.body.append(announcer);
let announceTimer;
let announcedField;

const spokenText = (node) => {
  const copy = node.cloneNode(true);
  copy.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
  copy.querySelectorAll('[role="img"][aria-label]').forEach((n) => n.replaceWith(`${n.getAttribute('aria-label')}: `));
  return copy.textContent.replace(/\s+/g, ' ').trim();
};

const announceError = (el) => {
  const error = el.dataset?.error ? document.getElementById(el.dataset.error) : null;
  if (!error) return;
  const label = el.labels?.[0] ? `${spokenText(el.labels[0])}: ` : '';
  clearTimeout(announceTimer);
  announcer.textContent = '';
  announcedField = el;
  announceTimer = setTimeout(() => {
    announcer.textContent = label + spokenText(error);
  }, 500);
};

const flagged = new WeakSet();
const announced = new WeakSet();
const supportsUserInvalid = typeof CSS !== 'undefined' && CSS.supports?.('selector(:user-invalid)');

const syncAria = (el, announce = false) => {
  if (!el?.matches?.('input, select, textarea') || el.type === 'checkbox' || el.type === 'radio') return;
  const invalid = supportsUserInvalid
    ? el.matches(':user-invalid') || el.classList.contains('user-invalid-fallback')
    : el.classList.contains('user-invalid-fallback');
  if (invalid) {
    if (announce && !announced.has(el)) {
      announceError(el);
      announced.add(el);
    }
    el.setAttribute('aria-invalid', 'true');
    linkError(el, true);
    flagged.add(el);
  } else if (flagged.has(el) || el.getAttribute('aria-invalid') !== 'true') {
    el.setAttribute('aria-invalid', 'false');
    linkError(el, false);
    flagged.delete(el);
    announced.delete(el);
    if (announcedField === el) {
      clearTimeout(announceTimer);
      announcer.textContent = '';
    }
  }
};

const UserInvalidFallback = (() => {
  const dirtyState = new WeakMap();
  const updateState = (input) => {
    const isValid = input.validity.valid;
    input.classList.toggle('user-invalid-fallback', !isValid);
    input.classList.toggle('user-valid-fallback', isValid);
    syncAria(input, !isValid);
  };
  const handleEvent = (event) => {
    const input = event.target;
    if (event.type === 'reset') {
      for (const control of input.elements || []) {
        dirtyState.delete(control);
        control.classList.remove('user-invalid-fallback', 'user-valid-fallback');
        if (control.matches?.('input, select, textarea')) syncAria(control);
      }
      return;
    }
    if (!input?.checkValidity) return;
    if (event.type === 'invalid') {
      dirtyState.set(input, { hasInteracted: true, hasBlurred: true });
      updateState(input);
      return;
    }
    if (event.type === 'input' || event.type === 'change') {
      const st = dirtyState.get(input) || { hasInteracted: false, hasBlurred: false };
      st.hasInteracted = true;
      dirtyState.set(input, st);
      if (st.hasBlurred) updateState(input);
    } else if (event.type === 'blur') {
      const st = dirtyState.get(input) || { hasInteracted: false, hasBlurred: false };
      st.hasBlurred = true;
      dirtyState.set(input, st);
      if (st.hasInteracted) updateState(input);
    }
  };
  return {
    init(root = document) {
      if (supportsUserInvalid) return;
      root.addEventListener('blur', handleEvent, true);
      root.addEventListener('input', handleEvent);
      root.addEventListener('change', handleEvent);
      root.addEventListener('invalid', handleEvent, true);
      root.addEventListener('reset', handleEvent, true);
    },
  };
})();

UserInvalidFallback.init(document);
document.querySelectorAll('input, select, textarea').forEach((el) => syncAria(el));
document.addEventListener('blur', (e) => syncAria(e.target, true), true);
document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.classList?.contains('user-invalid-fallback')) {
    el.classList.toggle('user-invalid-fallback', !el.validity.valid);
  }
  if (el.hasAttribute?.('aria-invalid')) syncAria(el);
});
document.addEventListener('change', (e) => {
  const el = e.target;
  if (el.classList?.contains('user-invalid-fallback')) {
    el.classList.toggle('user-invalid-fallback', !el.validity.valid);
  }
  syncAria(el, true);
}, true);
document.addEventListener('invalid', (e) => {
  const el = e.target;
  if (el?.matches?.('input, select, textarea') && !el.validity.valid) {
    el.classList.add('user-invalid-fallback');
  }
  announced.add(el);
  syncAria(el);
}, true);
document.addEventListener('reset', (e) => {
  setTimeout(() => [...e.target.elements].forEach((el) => syncAria(el)));
}, true);

/* --- UI helpers --- */
function setBannerStatus(el, message = '', kind = 'error') {
  el.textContent = message;
  el.className = `form-status ${kind}`;
  el.hidden = !message;
}

function showView(authenticated, username = '') {
  loginSection.hidden = authenticated;
  dashboardSection.hidden = !authenticated;
  if (authenticated) {
    $('#adminWhoami').textContent = `${username} 계정으로 로그인됨`;
  }
}

function validateCrossFields() {
  if (opensInput.value && closesInput.value && opensInput.value >= closesInput.value) {
    closesInput.setCustomValidity('닫는 시각은 여는 시각보다 늦어야 합니다.');
  } else {
    closesInput.setCustomValidity('');
  }
  const watchSec = Number(watchSecondsInput.value);
  const dailySec = Number(dailySecondsInput.value);
  if (Number.isFinite(watchSec) && Number.isFinite(dailySec) && dailySec < watchSec) {
    dailySecondsInput.setCustomValidity('일일 시청 한도는 1회 시청 시간 이상이어야 합니다.');
  } else {
    dailySecondsInput.setCustomValidity('');
  }
  syncAria(closesInput);
  syncAria(dailySecondsInput);
}

function renderClosedDates() {
  closedDatesList.replaceChildren();
  if (currentClosedDates.length === 0) {
    const emptyLi = document.createElement('li');
    emptyLi.className = 'date-empty';
    emptyLi.textContent = '등록된 휴교일이 없습니다.';
    closedDatesList.appendChild(emptyLi);
    return;
  }
  for (const dateStr of currentClosedDates) {
    const li = document.createElement('li');
    li.className = 'date-chip';
    const span = document.createElement('span');
    span.textContent = dateStr;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('aria-label', `${dateStr} 휴교일 삭제`);
    btn.textContent = '×';
    btn.addEventListener('click', () => {
      currentClosedDates = currentClosedDates.filter((d) => d !== dateStr);
      renderClosedDates();
    });
    li.append(span, btn);
    closedDatesList.appendChild(li);
  }
}

const REASON_LABELS = {
  open: '정상 공개 중',
  camera_off: '카메라 꺼짐 (관리자 수동 OFF)',
  closed_date: '휴교일 지정됨',
  closed_hours: '운영 시간/요일 외',
  in_class: '수업 시간 (시간표에 따라 카메라 꺼짐)',
};

// ── 교시 시간표 ──
let currentPeriods = [];       // [{ start: 'HH:MM', end: 'HH:MM' }]
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const minutesOf = (text) => Number(text.slice(0, 2)) * 60 + Number(text.slice(3));
const textOf = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

// 적은 교시가 올바른지 본다. 올바르면 시작 순으로 늘어놓은 목록을 준다.
function readTimetable() {
  const lead = Number(ttLeadInput.value);
  const periods = currentPeriods.map((period) => ({ start: period.start, end: period.end }));
  for (const period of periods) {
    if (!HHMM.test(period.start) || !HHMM.test(period.end)) return { ok: false, message: '교시의 시작과 끝 시각을 모두 적어 주세요.' };
    if (minutesOf(period.start) >= minutesOf(period.end)) return { ok: false, message: '교시의 끝 시각은 시작 시각보다 늦어야 합니다.' };
  }
  periods.sort((a, b) => minutesOf(a.start) - minutesOf(b.start));
  for (let i = 1; i < periods.length; i += 1) {
    if (minutesOf(periods[i].start) < minutesOf(periods[i - 1].end)) return { ok: false, message: '교시 시간이 서로 겹칩니다.' };
  }
  if (ttEnabledInput.checked && periods.length === 0) return { ok: false, message: '시간표를 쓰려면 교시를 한 개 이상 적어 주세요.' };
  return { ok: true, timetable: { enabled: ttEnabledInput.checked, leadMinutes: lead, periods } };
}

// 이 시간표대로면 언제 열리는지 글로 보여 준다(서버의 판단과 같은 규칙).
function renderTimetablePreview() {
  const preview = $('#ttPreview');
  const choice = readTimetable();
  ttError.hidden = choice.ok;
  ttError.textContent = choice.ok ? '' : choice.message;
  if (!choice.ok || !HHMM.test(opensInput.value) || !HHMM.test(closesInput.value)) { preview.textContent = ''; return; }
  if (!choice.timetable.periods.length) { preview.textContent = '교시를 적으면 열리는 시간이 여기에 보입니다.'; return; }
  const lead = Number.isInteger(choice.timetable.leadMinutes) ? choice.timetable.leadMinutes : 0;
  const windows = [];
  let from = minutesOf(opensInput.value);
  const until = minutesOf(closesInput.value) + 1;
  for (const period of choice.timetable.periods) {
    const closeFrom = Math.max(from, minutesOf(period.start)), closeTo = Math.min(until, minutesOf(period.end) - lead);
    if (closeTo <= closeFrom) continue;
    if (closeFrom > from) windows.push(`${textOf(from)}~${textOf(closeFrom)}`);
    from = closeTo;
  }
  if (from < until) windows.push(`${textOf(from)}~${textOf(until - 1)}`);
  const alwaysOpen = Boolean(settingsForm.querySelector('input[name="mode"][value="always_open"]:checked'));
  preview.textContent = alwaysOpen && ttEnabledInput.checked
    ? '운영 방식이 「24시간 상시 공개」라서 시간표가 적용되지 않습니다. 「정규 시간표 운영」으로 바꿔야 수업 시간에 닫힙니다.'
    : `${ttEnabledInput.checked ? '열리는 시간' : '켜면 열리는 시간'}: ${windows.join(', ') || '없음'}`;
}

function renderTimetable() {
  ttList.replaceChildren();
  if (!currentPeriods.length) {
    const empty = document.createElement('li');
    empty.className = 'tt-empty';
    empty.textContent = '등록된 교시가 없습니다. 학교 시간표대로 교시를 추가하세요.';
    ttList.appendChild(empty);
  }
  currentPeriods.forEach((period, index) => {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.textContent = `${index + 1}교시`;
    const start = document.createElement('input');
    start.type = 'time';
    start.value = period.start;
    start.setAttribute('aria-label', `${index + 1}교시 시작`);
    start.addEventListener('input', () => { period.start = start.value; renderTimetablePreview(); });
    const dash = document.createElement('span');
    dash.textContent = '~';
    const end = document.createElement('input');
    end.type = 'time';
    end.value = period.end;
    end.setAttribute('aria-label', `${index + 1}교시 끝`);
    end.addEventListener('input', () => { period.end = end.value; renderTimetablePreview(); });
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = '삭제';
    remove.setAttribute('aria-label', `${index + 1}교시 삭제`);
    remove.addEventListener('click', () => { currentPeriods.splice(index, 1); renderTimetable(); });
    li.append(name, start, dash, end, remove);
    ttList.appendChild(li);
  });
  renderTimetablePreview();
}

function populateTimetable(timetable) {
  const t = timetable || {};
  ttEnabledInput.checked = Boolean(t.enabled);
  ttLeadInput.value = String(t.leadMinutes ?? 5);
  currentPeriods = Array.isArray(t.periods) ? t.periods.map((period) => ({ start: String(period.start), end: String(period.end) })) : [];
  renderTimetable();
}

$('#ttAddBtn').addEventListener('click', () => {
  if (currentPeriods.length >= 14) return;
  // 앞 교시가 있으면 그 10분 뒤부터 50분으로 미리 채운다. 실제 시각은 고쳐 적는다.
  const last = currentPeriods[currentPeriods.length - 1];
  const from = last && HHMM.test(last.end) ? Math.min(minutesOf(last.end) + 10, 23 * 60) : NaN;
  currentPeriods.push(Number.isFinite(from) ? { start: textOf(from), end: textOf(Math.min(from + 50, 23 * 60 + 59)) } : { start: '', end: '' });
  renderTimetable();
});
ttEnabledInput.addEventListener('change', renderTimetablePreview);
for (const radio of settingsForm.querySelectorAll('input[name="mode"]')) radio.addEventListener('change', renderTimetablePreview);
ttLeadInput.addEventListener('input', renderTimetablePreview);
opensInput.addEventListener('input', renderTimetablePreview);
closesInput.addEventListener('input', renderTimetablePreview);

// ── 학교 안에서만 보기 ──
let currentNetworks = [];
let myAddress = '';
const NET_RE = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}(\/(1[6-9]|2\d|3[0-2]))?$|^[0-9a-f:]{2,39}$/i;

function renderNetworks() {
  acNetList.replaceChildren();
  if (!currentNetworks.length) {
    const empty = document.createElement('li');
    empty.className = 'date-empty';
    empty.textContent = '등록된 주소가 없습니다.';
    acNetList.appendChild(empty);
  }
  for (const entry of currentNetworks) {
    const li = document.createElement('li');
    li.className = 'date-chip';
    const span = document.createElement('span');
    span.textContent = entry === myAddress ? `${entry} (지금 이 접속)` : entry;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.setAttribute('aria-label', `${entry} 주소 삭제`);
    btn.textContent = '×';
    btn.addEventListener('click', () => { currentNetworks = currentNetworks.filter((item) => item !== entry); renderNetworks(); });
    li.append(span, btn);
    acNetList.appendChild(li);
  }
  $('#acMineText').textContent = myAddress
    ? `지금 이 화면의 접속 주소: ${myAddress}${currentNetworks.includes(myAddress) ? ' (등록됨)' : ' (등록되지 않음)'}`
    : '지금 접속 주소를 알 수 없습니다.';
  $('#acAddMineBtn').disabled = !myAddress || currentNetworks.includes(myAddress);
}

function addNetwork(entry) {
  const text = String(entry || '').trim().toLowerCase();
  const fail = (message) => { acNetError.textContent = message; acNetError.hidden = false; };
  if (!NET_RE.test(text)) { fail('203.0.113.7 또는 203.0.113.0/24 같은 형식으로 적어 주세요.'); return; }
  if (currentNetworks.length >= 8) { fail('주소는 최대 8개까지 등록할 수 있습니다.'); return; }
  acNetError.hidden = true;
  if (!currentNetworks.includes(text)) currentNetworks.push(text);
  acNetInput.value = '';
  renderNetworks();
}

function populateAccess(access, address) {
  const a = access || {};
  myAddress = typeof address === 'string' ? address : myAddress;
  acModeInput.value = ['off', 'network', 'network_or_location'].includes(a.mode) ? a.mode : 'off';
  currentNetworks = Array.isArray(a.networks) ? a.networks.map(String) : [];
  acLatInput.value = typeof a.lat === 'number' ? String(a.lat) : '';
  acLngInput.value = typeof a.lng === 'number' ? String(a.lng) : '';
  acRadiusInput.value = String(a.radiusM ?? 500);
  acNetError.hidden = true;
  renderNetworks();
}

$('#acAddBtn').addEventListener('click', () => addNetwork(acNetInput.value));
acNetInput.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); addNetwork(acNetInput.value); } });
$('#acAddMineBtn').addEventListener('click', () => addNetwork(myAddress));
$('#acHereBtn').addEventListener('click', () => {
  const text = $('#acHereText');
  if (!navigator.geolocation) { text.textContent = '이 브라우저에서는 위치를 알 수 없습니다. 위도·경도를 직접 적어 주세요.'; return; }
  text.textContent = '위치를 확인하는 중입니다…';
  navigator.geolocation.getCurrentPosition(
    (found) => {
      acLatInput.value = found.coords.latitude.toFixed(5);
      acLngInput.value = found.coords.longitude.toFixed(5);
      text.textContent = `채웠습니다(오차 약 ${Math.round(found.coords.accuracy)} m). 저장을 눌러야 적용됩니다.`;
    },
    () => { text.textContent = '위치를 확인하지 못했습니다. 위치 사용을 허용하거나 위도·경도를 직접 적어 주세요.'; },
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 },
  );
});

function ago(seconds) {
  return seconds < 90 ? `${seconds}초 전` : `${Math.round(seconds / 60)}분 전`;
}

function renderLiveSummary(data) {
  const pill = $('#liveOpenPill');
  pill.textContent = data.open ? '공개 중' : '비공개';
  const changes = Number.isFinite(data.nextChangeAt)
    ? ` · ${new Date(data.nextChangeAt).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })}에 ${data.open ? '닫힘' : '열림'}`
    : '';
  $('#statusReasonText').textContent = `${REASON_LABELS[data.reason] || data.reason || '-'}${changes}`;

  const dev = data.device || {};
  if (!data.open) {
    // 사이트가 닫혀 있으면 파이는 카메라 장치를 끄고 5분마다 대기 중임을 알린다.
    const waiting = dev.standbyAgeSeconds != null && dev.standbyAgeSeconds < 700;
    $('#deviceConnText').textContent = waiting
      ? `카메라 꺼짐 · 파이 대기 중 (${ago(dev.standbyAgeSeconds)} 확인)`
      : '카메라 꺼짐 · 파이가 대기 중인지 아직 확인되지 않음';
  } else if (!dev.hasFrame && !dev.lastSeenAt) {
    $('#deviceConnText').textContent = '연결 기록 없음';
  } else if (dev.stale) {
    $('#deviceConnText').textContent = `응답 지연 (${dev.ageSeconds ?? '?'}초 전)`;
  } else {
    $('#deviceConnText').textContent = `정상 연결 (${dev.ageSeconds ?? 0}초 전)`;
  }

  // 사진은 보는 사람이 있을 때만 올라온다. 사이트에는 사진이 남지 않고, 마지막으로 받은 때만 적혀 있다.
  $('#deviceFrameText').textContent = dev.capturedAt
    ? `${new Date(dev.capturedAt).toLocaleTimeString('ko-KR')}${dev.sample ? ' (합성)' : ''}`
    : '아직 없음 (보는 사람이 있을 때만 올라옴)';
  $('#deviceInventoryText').textContent =
    typeof dev.filledCount === 'number'
      ? `${dev.filledCount} / ${dev.totalSlots || 28}칸`
      : '판별 대기';

  const overrides = data.envOverrides || {};
  const messages = [];
  if (overrides.cameraAlwaysOpen) {
    messages.push('Vercel 환경 변수 CAMERA_ALWAYS_OPEN=true가 켜져 있어 시간표와 무관하게 항상 공개됩니다.');
  }
  if (overrides.cameraDisabled) {
    messages.push('Vercel 환경 변수 CAMERA_ENABLED=false가 켜져 있어 카메라가 강제 비활성화됩니다.');
  }
  if (messages.length > 0) {
    envOverrideBanner.textContent = messages.join(' ');
    envOverrideBanner.hidden = false;
  } else {
    envOverrideBanner.hidden = true;
  }
}

// ── 송출 설정 ──
// 영역은 카메라 화면 전체에 대한 % 네 개(왼쪽, 위, 너비, 높이)다. 주소나 비밀값은 다루지 않는다.
function readCrop() {
  if (bcCropWhole.checked) return { ok: true, crop: null };
  const [left, top, width, height] = cropInputs.map((el) => Number(el.value));
  const whole = [left, top, width, height].every(Number.isInteger);
  if (!whole || left < 0 || top < 0 || width < 10 || height < 10 || left + width > 100 || top + height > 100) {
    return { ok: false, crop: null };
  }
  return { ok: true, crop: [left, top, width, height] };
}

function renderCrop() {
  const whole = bcCropWhole.checked;
  for (const el of cropInputs) el.disabled = whole;
  cropGrid.setAttribute('aria-disabled', String(whole));
  const { ok, crop } = readCrop();
  cropError.hidden = ok;
  const showBox = photoIsWhole && ok && crop !== null && !cropPreview.hidden;
  cropBox.hidden = !showBox;
  if (showBox) {
    const [left, top, width, height] = crop;
    cropBox.style.left = `${left}%`;
    cropBox.style.top = `${top}%`;
    cropBox.style.width = `${width}%`;
    cropBox.style.height = `${height}%`;
  }
}

function setCropInputs(crop) {
  bcCropWhole.checked = !crop;
  const values = crop || [0, 0, 100, 100];
  cropInputs.forEach((el, index) => { el.value = String(values[index]); });
  renderCrop();
}

function populateBroadcast(broadcast) {
  const b = broadcast || {};
  bcHeightInput.value = String(b.height ?? 720);
  bcQualityInput.value = String(b.quality ?? 70);
  setCropInputs(Array.isArray(b.crop) ? b.crop : null);
  bcDailyInput.value = String(b.dailyMinutes ?? 45);
  renderEstimate();
}

// 하루 송출 시간을 다 쓴다고 할 때 한 달(등교일 22일) 동안 저장소가 주고받는 양을 어림한다.
// 사진 1장은 저장소에 한 번 쓰이고 1초에 한 번 읽힌다(글자로 바꿔 넣어 1.37배). 명령은 1초에 약 3.5회.
let lastPhotoBytes = 0;
// 보는 사람이 없어도 드는 명령(한 달): 열려 있는 동안 파이가 5초마다 "보는 사람이 있는지" 묻고 30초마다 신호를 보낸다.
// 하루 종일 1분마다 상태를 확인하고, 닫혀 있는 동안에는 5분마다 대기 신호를 보낸다. 각각 명령 1회.
// 시간표를 켜면 열려 있는 시간이 줄어 이보다 적게 든다.
function idleCommands() {
  const minutesOfDay = (value) => { const m = /^(\d{1,2}):(\d{2})$/.exec(value || ''); return m ? Number(m[1]) * 60 + Number(m[2]) : NaN; };
  const alwaysOpen = Boolean(settingsForm.querySelector('input[name="mode"][value="always_open"]:checked'));
  let openSeconds = alwaysOpen ? 86400 : (minutesOfDay(closesInput.value) - minutesOfDay(opensInput.value)) * 60;
  if (!Number.isFinite(openSeconds) || openSeconds <= 0) openSeconds = 9 * 3600;
  const openDays = alwaysOpen ? 30 : 22;
  return Math.round((openSeconds / 5 + openSeconds / 30) * openDays + (86400 / 60) * 30 + ((86400 - openSeconds) / 300) * 30);
}
function renderEstimate() {
  const minutes = Number(bcDailyInput.value);
  if (!Number.isFinite(minutes) || minutes <= 0) { bcEstimate.textContent = ''; return; }
  const seconds = minutes * 60 * 22;
  const idle = idleCommands();
  const commands = Math.round((seconds * 3.5 + idle) / 10000);
  const idleText = `보는 사람이 없어도 드는 약 ${Math.round(idle / 10000)}만 회 포함`;
  if (!lastPhotoBytes) {
    bcEstimate.textContent = `다 쓰면 한 달 명령 약 ${commands}만 회(무료 50만 회, ${idleText}). 데이터 양은 사진이 한 번 올라온 뒤에 어림해 보여 줍니다.`
      + (commands > 40 ? ' · 한도에 가깝습니다. 시간을 줄이세요.' : '');
    return;
  }
  const gb = (seconds * lastPhotoBytes * 1.37 * 2) / 1e9;
  const tight = gb > 8 || commands > 40;
  bcEstimate.textContent = `지금 사진 크기(약 ${Math.round(lastPhotoBytes / 1024)} KB)로 다 쓰면 한 달 약 ${gb.toFixed(1)} GB(무료 10 GB) · 명령 약 ${commands}만 회(무료 50만 회, ${idleText})`
    + (tight ? ' · 한도에 가깝습니다. 시간을 줄이거나 영상 높이·품질을 낮추세요.' : '');
}
bcDailyInput.addEventListener('input', renderEstimate);
opensInput.addEventListener('input', renderEstimate);
closesInput.addEventListener('input', renderEstimate);
for (const radio of settingsForm.querySelectorAll('input[name="mode"]')) radio.addEventListener('change', renderEstimate);

function renderBroadcastState(data) {
  const broadcast = data.broadcast || {};
  const dev = data.device || {};
  const revision = Number(broadcast.revision) || 0;
  const applied = dev.broadcastApplied;
  let text;
  let state = 'pending';
  if (!revision) {
    text = '아직 저장한 송출 설정이 없습니다. 파이는 자체 설정으로 올리고 있습니다.';
  } else if (applied === revision) {
    text = dev.width ? `파이에 적용됨 · 마지막으로 올라온 사진 ${dev.width}×${dev.height || '?'}${dev.bytes ? ` · 약 ${Math.round(dev.bytes / 1024)} KB` : ''}` : '파이에 적용됨 · 보는 사람이 생기면 이 설정으로 사진을 올립니다.';
    state = 'applied';
  } else if (!data.open) {
    text = '저장됨 · 지금은 카메라가 꺼져 있습니다. 다시 열리면 파이가 이 설정으로 올립니다.';
  } else if (applied === null || applied === undefined) {
    text = '파이가 적용 여부를 알려 주지 않습니다. 파이의 프로그램이 예전 판이면 새 판으로 바꿔야 적용됩니다.';
  } else {
    text = '저장됨 · 파이가 가져가기를 기다리는 중입니다(최대 1분, 파이가 꺼져 있으면 켜질 때).';
  }
  broadcastAppliedText.textContent = text;
  broadcastAppliedText.dataset.state = state;

  if (dev.bytes && dev.bytes !== lastPhotoBytes) { lastPhotoBytes = dev.bytes; renderEstimate(); }

  // 지금 사진이 화면 전체일 때만 그 위에서 영역을 끌어서 고를 수 있다.
  photoIsWhole = Boolean(revision) && applied === revision && !Array.isArray(broadcast.crop);
  siteOpen = Boolean(data.open);
  cropLoadBtn.disabled = !siteOpen || cropLoading;
  if (!siteOpen) dropCropPhoto();
  renderCropHint();
  renderCrop();
}

// 영역 미리보기 사진. 사이트에는 사진이 남아 있지 않으므로, 버튼을 누르면 파이에 사진을 청해 한 장 받아 온다.
// 받은 사진은 이 화면의 메모리에만 두고, 새로 받거나 화면이 닫히면 버린다.
let siteOpen = false, cropLoading = false, cropPhotoUrl = '';
function dropCropPhoto() {
  if (cropPhotoUrl) { URL.revokeObjectURL(cropPhotoUrl); cropPhotoUrl = ''; }
  cropImage.removeAttribute('src');
  cropPreview.hidden = true;
}
function renderCropHint(note = '') {
  const shown = Boolean(cropPhotoUrl);
  cropPreview.dataset.drag = String(photoIsWhole && shown);
  if (note) cropHint.textContent = note;
  else if (!siteOpen) cropHint.textContent = '카메라가 공개 중일 때 "지금 사진 불러오기"로 미리보기를 받을 수 있습니다. 숫자로는 언제든 정할 수 있습니다.';
  else if (!shown) cropHint.textContent = '"지금 사진 불러오기"를 누르면 파이가 사진을 한 장 보내 줍니다(몇 초 걸립니다).';
  else if (photoIsWhole) cropHint.textContent = '사진 위를 끌어서 영역을 고를 수 있습니다. 저장해야 적용됩니다.';
  else cropHint.textContent = '지금 사진은 화면 전체가 아닐 수 있습니다. 끌어서 고르려면 "카메라 화면 전체를 내보내기"로 저장하고, 파이에 적용된 뒤 다시 불러오세요.';
}
async function loadCropPhoto() {
  if (cropLoading || !siteOpen) return;
  cropLoading = true;
  cropLoadBtn.disabled = true;
  renderCropHint('파이에 사진을 청하는 중입니다…');
  let blob = null;
  for (let attempt = 0; attempt < 12 && !blob; attempt += 1) {      // 파이가 알아채고 보내기까지 몇 초 걸린다
    try {
      const response = await fetch('/api/frame', { cache: 'no-store', credentials: 'same-origin' });
      if (response.ok) blob = await response.blob();
      else if (response.status !== 404) break;
    } catch { break; }
    if (!blob) await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  cropLoading = false;
  cropLoadBtn.disabled = !siteOpen;
  if (!blob || !blob.size) {
    renderCropHint('사진을 받지 못했습니다. 카메라가 공개 중인지, 파이가 연결돼 있는지, 오늘 송출 시간이 남았는지 확인하세요.');
    return;
  }
  const old = cropPhotoUrl;
  cropPhotoUrl = URL.createObjectURL(blob);
  cropImage.src = cropPhotoUrl;
  if (old) URL.revokeObjectURL(old);
  cropPreview.hidden = false;
  renderCropHint();
  renderCrop();
}
cropLoadBtn.addEventListener('click', loadCropPhoto);

cropImage.addEventListener('error', dropCropPhoto);
bcCropWhole.addEventListener('change', renderCrop);
for (const el of cropInputs) el.addEventListener('input', renderCrop);

// 사진 위에서 끌어 영역 고르기
let dragFrom = null;
const pointPercent = (event) => {
  const rect = cropPreview.getBoundingClientRect();
  const clamp = (value) => Math.min(100, Math.max(0, value));
  return [clamp(((event.clientX - rect.left) / rect.width) * 100), clamp(((event.clientY - rect.top) / rect.height) * 100)];
};
const dragTo = (event) => {
  const [x, y] = pointPercent(event);
  const left = Math.round(Math.min(dragFrom[0], x));
  const top = Math.round(Math.min(dragFrom[1], y));
  const width = Math.min(100 - left, Math.max(10, Math.round(Math.abs(x - dragFrom[0]))));
  const height = Math.min(100 - top, Math.max(10, Math.round(Math.abs(y - dragFrom[1]))));
  setCropInputs([Math.min(left, 90), Math.min(top, 90), width, height]);
};
cropPreview.addEventListener('pointerdown', (event) => {
  if (cropPreview.dataset.drag !== 'true') return;
  dragFrom = pointPercent(event);
  cropPreview.setPointerCapture(event.pointerId);
  event.preventDefault();
});
cropPreview.addEventListener('pointermove', (event) => { if (dragFrom) dragTo(event); });
const endDrag = (event) => {
  if (!dragFrom) return;
  dragTo(event);
  dragFrom = null;
};
cropPreview.addEventListener('pointerup', endDrag);
cropPreview.addEventListener('pointercancel', () => { dragFrom = null; });

function populatePolicyForm(policy) {
  cameraEnabledInput.checked = Boolean(policy.cameraEnabled);
  cameraEnabledLabel.textContent = cameraEnabledInput.checked ? '켜짐' : '꺼짐';

  const modeValue = policy.mode === 'always_open' ? 'always_open' : 'scheduled';
  const radio = settingsForm.querySelector(`input[name="mode"][value="${modeValue}"]`);
  if (radio) radio.checked = true;

  const activeDays = new Set(Array.isArray(policy.weekdays) ? policy.weekdays : [1, 2, 3, 4, 5]);
  for (const box of settingsForm.querySelectorAll('input[name="weekdays"]')) {
    box.checked = activeDays.has(Number(box.value));
  }

  opensInput.value = policy.opens || '08:00';
  closesInput.value = policy.closes || '17:00';
  currentClosedDates = Array.isArray(policy.closedDates) ? [...policy.closedDates].sort() : [];
  renderClosedDates();

  watchSecondsInput.value = String(policy.watchSeconds ?? 60);
  dailySecondsInput.value = String(policy.dailySeconds ?? 300);
  cooldownSecondsInput.value = String(policy.cooldownSeconds ?? 30);
  currentPolicyExtras = {
    staleSeconds: policy.staleSeconds ?? 90,
    pollIntervalMs: policy.pollIntervalMs ?? 2000,
  };
  validateCrossFields();
}

async function apiFetch(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (csrfToken && options.method && options.method !== 'GET') {
    headers['X-Admin-CSRF'] = csrfToken;
  }
  const response = await fetch(url, {
    ...options,
    headers,
    credentials: 'same-origin',
  });
  const data = await response.json().catch(() => ({}));
  return { response, data };
}

async function loadSettings() {
  setBannerStatus(saveStatus, '');
  const { response, data } = await apiFetch('/api/admin/settings', { cache: 'no-store' });
  if (response.status === 401) {
    csrfToken = '';
    showView(false);
    setBannerStatus(loginStatus, '세션이 만료되었습니다. 다시 로그인해 주세요.');
    return;
  }
  if (!response.ok || !data.ok) {
    setBannerStatus(saveStatus, data.message || '설정을 불러오지 못했습니다.');
    return;
  }
  populatePolicyForm(data.policy);
  populateBroadcast(data.broadcast);
  populateTimetable(data.timetable);
  populateAccess(data.access, data.yourAddress);
  renderLiveSummary(data);
  renderBroadcastState(data);
}

async function checkSession() {
  if (location.protocol === 'file:') {
    setBannerStatus(loginStatus, '오프라인 미리보기 파일에서는 관리자 로그인을 사용할 수 없습니다.');
    return;
  }
  try {
    const { response, data } = await apiFetch('/api/admin/me', { cache: 'no-store' });
    if (!response.ok) throw new Error('session check failed');
    notConfiguredBanner.hidden = data.configured !== false;
    if (data.authenticated) {
      csrfToken = data.csrfToken || '';
      showView(true, data.username || '관리자');
      await loadSettings();
    } else {
      showView(false);
    }
  } catch {
    setBannerStatus(loginStatus, '서버와 통신하지 못했습니다. 잠시 후 새로고침해 주세요.');
  }
}

/* --- Event listeners --- */
togglePasswordBtn.addEventListener('click', () => {
  const reveal = passwordInput.type === 'password';
  passwordInput.type = reveal ? 'text' : 'password';
  togglePasswordBtn.textContent = reveal ? '숨기기' : '보기';
  togglePasswordBtn.setAttribute('aria-pressed', String(reveal));
});

cameraEnabledInput.addEventListener('change', () => {
  cameraEnabledLabel.textContent = cameraEnabledInput.checked ? '켜짐' : '꺼짐';
});

opensInput.addEventListener('change', validateCrossFields);
closesInput.addEventListener('change', validateCrossFields);
watchSecondsInput.addEventListener('input', validateCrossFields);
dailySecondsInput.addEventListener('input', validateCrossFields);

$('#addClosedDateBtn').addEventListener('click', () => {
  const val = closedDateInput.value;
  if (!val) {
    setBannerStatus(saveStatus, '추가할 휴교일 날짜를 먼저 선택해 주세요.');
    closedDateInput.focus();
    return;
  }
  if (currentClosedDates.includes(val)) {
    setBannerStatus(saveStatus, `${val}은 이미 휴교일로 등록되어 있습니다.`);
    return;
  }
  if (currentClosedDates.length >= 60) {
    setBannerStatus(saveStatus, '휴교일은 최대 60개까지만 등록할 수 있습니다.');
    return;
  }
  currentClosedDates = [...currentClosedDates, val].sort();
  closedDateInput.value = '';
  renderClosedDates();
  setBannerStatus(saveStatus, '');
});

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  setBannerStatus(loginStatus, '');

  if (!loginForm.checkValidity()) {
    const firstInvalid = loginForm.querySelector(':invalid');
    if (firstInvalid) firstInvalid.focus();
    return;
  }

  const submitBtn = $('#loginSubmitBtn');
  submitBtn.disabled = true;
  try {
    const { response, data } = await apiFetch('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: usernameInput.value.trim(),
        password: passwordInput.value,
      }),
    });
    if (!response.ok || !data.ok) {
      setBannerStatus(loginStatus, data.message || '로그인에 실패했습니다.');
      return;
    }
    csrfToken = data.csrfToken || '';
    passwordInput.value = '';
    showView(true, data.username || usernameInput.value.trim());
    await loadSettings();
  } catch {
    setBannerStatus(loginStatus, '네트워크 오류로 로그인하지 못했습니다.');
  } finally {
    submitBtn.disabled = false;
  }
});

$('#logoutBtn').addEventListener('click', async () => {
  try {
    await apiFetch('/api/admin/logout', { method: 'POST' });
  } finally {
    csrfToken = '';
    showView(false);
    setBannerStatus(loginStatus, '안전하게 로그아웃되었습니다.', 'success');
  }
});

$('#reloadSettingsBtn').addEventListener('click', () => loadSettings());

settingsForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  setBannerStatus(saveStatus, '');
  validateCrossFields();

  if (!settingsForm.checkValidity()) {
    const firstInvalid = settingsForm.querySelector(':invalid');
    const box = firstInvalid && firstInvalid.closest('details');
    if (box) box.open = true;                      // 접힌 칸 안의 잘못된 값도 보이게 한다
    if (firstInvalid) firstInvalid.focus();
    return;
  }

  const cropChoice = readCrop();
  if (!cropChoice.ok) {
    $('#broadcastBox').open = true;
    renderCrop();
    cropInputs[2].focus();
    return;
  }

  const timetableChoice = readTimetable();
  if (!timetableChoice.ok) {
    $('#timetableBox').open = true;
    renderTimetablePreview();
    ttList.scrollIntoView({ block: 'center' });
    return;
  }
  const hasPlace = acLatInput.value.trim() !== '' && acLngInput.value.trim() !== '';
  const accessChoice = {
    mode: acModeInput.value,
    networks: currentNetworks,
    lat: hasPlace ? Number(acLatInput.value) : null,
    lng: hasPlace ? Number(acLngInput.value) : null,
    radiusM: Number(acRadiusInput.value),
  };

  const modeRadio = settingsForm.querySelector('input[name="mode"]:checked');
  const weekdays = [...settingsForm.querySelectorAll('input[name="weekdays"]:checked')]
    .map((el) => Number(el.value))
    .sort((a, b) => a - b);

  const payload = {
    cameraEnabled: cameraEnabledInput.checked,
    mode: modeRadio ? modeRadio.value : 'scheduled',
    weekdays,
    opens: opensInput.value,
    closes: closesInput.value,
    closedDates: currentClosedDates,
    watchSeconds: Number(watchSecondsInput.value),
    dailySeconds: Number(dailySecondsInput.value),
    cooldownSeconds: Number(cooldownSecondsInput.value),
    staleSeconds: currentPolicyExtras.staleSeconds,
    pollIntervalMs: currentPolicyExtras.pollIntervalMs,
    broadcast: {
      height: Number(bcHeightInput.value),
      quality: Number(bcQualityInput.value),
      crop: cropChoice.crop,
      dailyMinutes: Number(bcDailyInput.value),
    },
    timetable: timetableChoice.timetable,
    access: accessChoice,
  };

  const saveBtn = $('#saveSettingsBtn');
  saveBtn.disabled = true;
  try {
    const { response, data } = await apiFetch('/api/admin/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (response.status === 401) {
      csrfToken = '';
      showView(false);
      setBannerStatus(loginStatus, '세션이 만료되었습니다. 다시 로그인해 주세요.');
      return;
    }
    if (!response.ok || !data.ok) {
      setBannerStatus(saveStatus, data.message || '설정을 저장하지 못했습니다.');
      if (/접속 제한|네트워크 주소|학교 위치|반경/.test(data.message || '')) $('#accessBox').open = true;
      if (/교시|시간표/.test(data.message || '')) $('#timetableBox').open = true;
      return;
    }
    populatePolicyForm(data.policy);
    await loadSettings();
    setBannerStatus(saveStatus, '운영 설정을 저장했습니다.', 'success');
  } catch {
    setBannerStatus(saveStatus, '네트워크 오류로 저장하지 못했습니다.');
  } finally {
    saveBtn.disabled = false;
  }
});

checkSession();

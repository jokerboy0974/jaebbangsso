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

let csrfToken = '';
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
};

function renderLiveSummary(data) {
  const pill = $('#liveOpenPill');
  pill.textContent = data.open ? '공개 중' : '비공개';
  $('#statusReasonText').textContent = REASON_LABELS[data.reason] || data.reason || '-';

  const dev = data.device || {};
  if (!dev.hasFrame && !dev.lastSeenAt) {
    $('#deviceConnText').textContent = '연결 기록 없음';
  } else if (dev.stale) {
    $('#deviceConnText').textContent = `응답 지연 (${dev.ageSeconds ?? '?'}초 전)`;
  } else {
    $('#deviceConnText').textContent = `정상 연결 (${dev.ageSeconds ?? 0}초 전)`;
  }

  $('#deviceFrameText').textContent = dev.frameSeq
    ? `#${dev.frameSeq}${dev.sample ? ' (합성)' : ''}`
    : '없음';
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
  renderLiveSummary(data);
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
    if (firstInvalid) firstInvalid.focus();
    return;
  }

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

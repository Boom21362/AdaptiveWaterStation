'use strict';

const byId = id => document.getElementById(id);
const login = byId('login');
const otpRequest = byId('otp-request');
const otpVerify = byId('otp-verify');
const stationEdit = byId('station-edit');
const stations = byId('stations');
const authStatus = byId('auth-status');
const dashboardStatus = byId('dashboard-status');
const date = new Intl.DateTimeFormat('th-TH', {dateStyle: 'short', timeStyle: 'medium', timeZone: 'Asia/Bangkok'});
const number = new Intl.NumberFormat('th-TH');
const errors = {
  invalid_credentials: 'อีเมลหรือรหัสผ่านไม่ถูกต้อง หรือบัญชียังไม่เปิดใช้งาน',
  invalid_otp_or_password: 'ตรวจรหัส OTP และใช้รหัสผ่านอย่างน้อย 12 ตัวอักษร (ไม่เกิน 256 ไบต์)',
  invalid_or_expired_otp: 'OTP ไม่ถูกต้อง หมดอายุ หรือใช้ครบจำนวนครั้งแล้ว ลองขอรหัสใหม่',
  invalid_email: 'ตรวจรูปแบบอีเมลอีกครั้ง',
  too_many_requests: 'ส่งคำขอถี่เกินไป โปรดลองใหม่ภายหลัง',
  station_not_found: 'ไม่พบสถานีหรือคุณไม่มีสิทธิ์เข้าถึงแล้ว',
  only_name_and_location_can_be_updated: 'กรุณาตรวจชื่อและตำแหน่งสถานี'
};

let session;
let activeRefresh;
let stationList = [];

function showAuth(mode) {
  const signingIn = mode === 'login';
  login.hidden = !signingIn;
  byId('activation').hidden = signingIn;
  byId('auth-title').textContent = signingIn ? 'เข้าสู่ระบบ' : 'เปิดใช้บัญชีผู้ดูแล';
  byId('show-login').setAttribute('aria-pressed', String(signingIn));
  byId('show-activation').setAttribute('aria-pressed', String(!signingIn));
  authStatus.textContent = '';
}

function clearStation() {
  byId('station-details').hidden = true;
  byId('telemetry').hidden = true;
  byId('device-list').replaceChildren();
  stationEdit.reset();
  delete stationEdit.dataset.station;
}

function endSession(message) {
  activeRefresh?.abort();
  session = undefined;
  stationList = [];
  stations.replaceChildren();
  clearStation();
  byId('account').textContent = '';
  byId('dashboard').hidden = true;
  byId('auth-panel').hidden = false;
  byId('refresh').disabled = false;
  showAuth('login');
  authStatus.textContent = message;
}

async function api(path, {method = 'GET', data, auth, signal} = {}) {
  const headers = {};
  if (auth) headers.Authorization = `Bearer ${auth}`;
  if (data) headers['Content-Type'] = 'application/json';
  const response = await fetch(path, {method, signal, headers, body: data && JSON.stringify(data), cache: 'no-store'});
  if (auth && response.status === 401 && session === auth) endSession('เซสชันสิ้นสุดแล้ว กรุณาเข้าสู่ระบบอีกครั้ง');
  const value = await response.json();
  if (!response.ok) throw new Error(errors[value.error] || 'ดำเนินการไม่สำเร็จ กรุณาลองใหม่');
  return value;
}

function runForm(form, status, action) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const buttons = [...form.querySelectorAll('button')];
    if (buttons.some(button => button.disabled)) return;
    buttons.forEach(button => { button.disabled = true; });
    status.textContent = '';
    try {
      await action(Object.fromEntries(new FormData(form)));
    } catch (error) {
      status.textContent = error.message;
    } finally {
      buttons.forEach(button => { button.disabled = false; });
      if (form.elements.password) form.elements.password.value = '';
    }
  });
}

async function requestOtp(action) {
  await api(`/api/auth/${action}`, {method: 'POST', data: {email: otpRequest.elements.email.value}});
  otpVerify.hidden = false;
  byId('resend').hidden = false;
  authStatus.textContent = 'หากอีเมลนี้ได้รับเชิญ ให้ตรวจกล่องจดหมายเพื่อดู OTP รหัสใช้ได้ 10 นาที และขอใหม่ได้หลัง 1 นาที';
}

byId('show-login').onclick = () => showAuth('login');
byId('show-activation').onclick = () => showAuth('activation');
runForm(otpRequest, authStatus, () => requestOtp('register'));
byId('resend').onclick = async event => {
  if (!otpRequest.reportValidity()) return;
  const button = event.currentTarget;
  button.disabled = true;
  try { await requestOtp('resend-otp'); }
  catch (error) { authStatus.textContent = error.message; }
  finally { button.disabled = false; }
};

runForm(otpVerify, authStatus, async data => {
  data.email = otpRequest.elements.email.value;
  await api('/api/auth/verify-otp', {method: 'POST', data});
  login.elements.email.value = data.email;
  otpRequest.reset();
  otpVerify.reset();
  otpVerify.hidden = true;
  byId('resend').hidden = true;
  showAuth('login');
  authStatus.textContent = 'เปิดใช้บัญชีแล้ว เข้าสู่ระบบด้วยรหัสผ่านที่เพิ่งตั้งได้เลย';
  login.elements.password.focus();
});

runForm(login, authStatus, async data => {
  const result = await api('/api/auth/login', {method: 'POST', data});
  session = result.token;
  const {admin} = await api('/api/auth/me', {auth: session});
  byId('account').textContent = admin.email;
  byId('auth-panel').hidden = true;
  byId('dashboard').hidden = false;
  await refresh(true);
});

async function listStations(options) {
  const items = [];
  let page;
  do {
    const lastId = items.at(-1)?.station_id;
    page = await api(`/api/stations?limit=100${lastId ? `&after_id=${lastId}` : ''}`, options);
    items.push(...page.stations);
  } while (page.stations.length === page.limit);
  return items;
}

function renderStation(station, samples) {
  const labels = {STANDBY: 'พร้อมใช้งาน', DISPENSING: 'กำลังจ่ายน้ำ'};
  byId('operation').textContent = labels[station.operation_status] || 'ยังไม่ทราบ';
  byId('water').textContent = station.remaining_water_ml == null ? 'ยังไม่ทราบ' : `${number.format(station.remaining_water_ml)} มล.`;
  const lastSeen = [station.last_seen_at, samples[0]?.received_at].filter(Boolean)
    .map(value => new Date(value).getTime()).reduce((latest, value) => Math.max(latest, value), 0);
  byId('last-seen').textContent = lastSeen ? date.format(lastSeen) : 'ยังไม่มีข้อมูล';
  if (stationEdit.dataset.station !== String(station.station_id)) {
    stationEdit.elements.name.value = station.name;
    stationEdit.elements.location.value = station.location || '';
    stationEdit.dataset.station = station.station_id;
  }
  byId('station-details').hidden = false;
  byId('devices-empty').hidden = samples.length > 0;
  byId('device-list').replaceChildren(...samples.map(sample => {
    const item = document.createElement('li');
    const label = document.createElement('strong');
    label.textContent = `${sample.device_id} · ${date.format(new Date(sample.received_at))}`;
    const payload = document.createElement('pre');
    payload.textContent = JSON.stringify(sample.raw_payload, null, 2);
    item.append(label, payload);
    return item;
  }));
  byId('telemetry').hidden = false;
}

async function refresh(reloadStations = false) {
  if (!session) return;
  activeRefresh?.abort();
  const controller = new AbortController();
  activeRefresh = controller;
  const options = {auth: session, signal: controller.signal};
  byId('refresh').disabled = true;
  try {
    if (reloadStations) {
      const old = stations.value;
      const items = await listStations(options);
      if (controller.signal.aborted) return;
      stationList = items;
      stations.replaceChildren(...items.map(station => new Option(station.name, station.station_id)));
      if (items.some(station => String(station.station_id) === old)) stations.value = old;
    }
    if (!stationList.length) {
      clearStation();
      dashboardStatus.textContent = 'ยังไม่มีสถานีที่กำหนดให้บัญชีนี้';
      return;
    }
    const id = encodeURIComponent(stations.value);
    const [station, telemetry] = await Promise.all([
      api(`/api/stations/${id}`, options),
      api(`/api/telemetry?station_id=${id}`, options)
    ]);
    if (controller.signal.aborted) return;
    renderStation(station, telemetry.samples);
    dashboardStatus.textContent = `อัปเดต ${date.format(new Date())}`;
  } catch (error) {
    if (controller.signal.aborted) return;
    clearStation();
    dashboardStatus.textContent = error.message;
  } finally {
    if (activeRefresh === controller) {
      activeRefresh = undefined;
      byId('refresh').disabled = false;
    }
  }
}

stations.onchange = () => { clearStation(); refresh(); };
byId('refresh').onclick = () => refresh(true);
runForm(stationEdit, dashboardStatus, async data => {
  const id = stations.value;
  const auth = session;
  await api(`/api/stations/${encodeURIComponent(id)}`, {method: 'PATCH', data, auth});
  if (auth === session && id === stations.value) {
    delete stationEdit.dataset.station;
    await refresh(true);
  }
});

byId('logout').onclick = async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await api('/api/auth/logout', {method: 'POST', auth: session});
    endSession('ออกจากระบบแล้ว');
  } catch (error) {
    if (session) dashboardStatus.textContent = error.message;
  } finally {
    button.disabled = false;
  }
};

setInterval(() => {
  if (session && !document.hidden && !activeRefresh) refresh(true);
}, 15_000);

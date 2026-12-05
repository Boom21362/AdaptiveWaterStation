'use strict';

const byId = id => document.getElementById(id);
const login = byId('login');
const stationEdit = byId('station-edit');
const stations = byId('stations');
const authStatus = byId('auth-status');
const dashboardStatus = byId('dashboard-status');
const date = new Intl.DateTimeFormat('en-GB', {dateStyle: 'short', timeStyle: 'medium', timeZone: 'Asia/Bangkok'});
const number = new Intl.NumberFormat('en-GB');
const errors = {
  invalid_credentials: 'The email or password is incorrect.',
  invalid_email_or_password: 'Enter a valid email and password.',
  invalid_email: 'Enter a valid email address.',
  too_many_requests: 'Too many requests. Try again later.',
  station_not_found: 'This station was not found or you no longer have access.',
  only_name_and_location_can_be_updated: 'Check the station name and location.'
};

let session;
let activeRefresh;
let stationList = [];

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
  authStatus.textContent = message;
}

async function api(path, {method = 'GET', data, auth, signal} = {}) {
  const headers = {};
  if (auth) headers.Authorization = `Bearer ${auth}`;
  if (data) headers['Content-Type'] = 'application/json';
  const response = await fetch(path, {method, signal, headers, body: data && JSON.stringify(data), cache: 'no-store'});
  if (auth && response.status === 401 && session === auth) endSession('Your session has ended. Sign in again.');
  const value = await response.json();
  if (!response.ok) throw new Error(errors[value.error] || 'Something went wrong. Try again.');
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
  const labels = {STANDBY: 'Ready', DISPENSING: 'Dispensing'};
  byId('operation').textContent = labels[station.operation_status] || 'Unknown';
  byId('water').textContent = station.remaining_water_ml == null ? 'Unknown' : `${number.format(station.remaining_water_ml)} mL`;
  const lastSeen = [station.last_seen_at, samples[0]?.received_at].filter(Boolean)
    .map(value => new Date(value).getTime()).reduce((latest, value) => Math.max(latest, value), 0);
  byId('last-seen').textContent = lastSeen ? date.format(lastSeen) : 'No data received';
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
      dashboardStatus.textContent = 'No stations have been assigned to this account.';
      return;
    }
    const id = encodeURIComponent(stations.value);
    const [station, telemetry] = await Promise.all([
      api(`/api/stations/${id}`, options),
      api(`/api/telemetry?station_id=${id}`, options)
    ]);
    if (controller.signal.aborted) return;
    renderStation(station, telemetry.samples);
    dashboardStatus.textContent = `Updated ${date.format(new Date())}`;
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
    endSession('Signed out.');
  } catch (error) {
    if (session) dashboardStatus.textContent = error.message;
  } finally {
    button.disabled = false;
  }
};

setInterval(() => {
  if (session && !document.hidden && !activeRefresh) refresh(true);
}, 15_000);

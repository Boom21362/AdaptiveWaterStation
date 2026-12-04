'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const {once} = require('node:events');
const {PGlite} = require('@electric-sql/pglite');
const createHandler = require('../api.cjs');

const adminA = 'admin-a@example.test';
const adminB = 'admin-b@example.test';
const uninvited = 'public@example.test';
const password = 'fixture admin password';
const bridgeKey = 'B'.repeat(43);

async function apply(db, name) {
  await db.exec(await fs.readFile(path.join(__dirname, '../../database', name), 'utf8'));
}

test('invited admin activation, station isolation, bridge ingest, and database rollback', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await apply(db, 'schema.sql');
  await apply(db, '003-admin-auth.sql');
  await db.exec(`INSERT INTO dispenser (name,tank_capacity_ml) VALUES ('A only',1000),('Shared',2000),('B only',3000);
    INSERT INTO device (device_id,dispenser_id,role) VALUES ('a-device',1,'NODE'),('shared-device',2,'NODE'),('b-device',3,'NODE');
    INSERT INTO dashboard_admin (email) VALUES ('${adminA}'),('${adminB}');
    INSERT INTO dashboard_admin_station VALUES (1,1),(1,2),(2,2),(2,3);
    INSERT INTO fill_session (dispenser_id,started_at,ended_at,volume_ml) VALUES (1,now(),now(),100),(2,now(),now(),200),(3,now(),now(),300);
    INSERT INTO tank_refill (dispenser_id,refilled_at,added_volume_ml) VALUES (1,now(),100),(2,now(),200),(3,now(),300);`);
  const mail = [];
  let smtpFailure = false;
  // In this fixture email is captured in memory, with an injectable failure.
  const auth = {jwtSecret: 'J'.repeat(43), otpSecret: 'O'.repeat(43), bridgeKey,
    sendMail: async (to, subject, body) => {
      if (smtpFailure) throw Object.assign(new Error('fixture SMTP failure'), {code: 'ETEST'});
      mail.push({to, subject, body});
    }};
  const origin = 'https://dashboard.example.test';
  const server = http.createServer(createHandler(db, {auth, origins: [origin]}));
  server.listen(0, '127.0.0.1');
  t.after(async () => {server.close(); await once(server, 'close');});
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  async function request(route, status, {data, method = data ? 'POST' : 'GET', token} = {}) {
    const headers = {Origin: origin};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (data) headers['Content-Type'] = 'application/json';
    const response = await fetch(base + route, {method, headers, body: data && JSON.stringify(data)});
    const json = await response.json();
    assert.equal(response.status, status, `${method} ${route} ${JSON.stringify(json.error || '')}`);
    return json;
  }
  const lastOtp = () => /\b\d{6}\b/.exec(mail.at(-1).body)[0];
  const send = (route, status, data) => request(`/api/auth/${route}`, status, {data});

  const preflight = await fetch(`${base}/api/auth/login`, {method: 'OPTIONS', headers: {Origin: origin}});
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('access-control-allow-headers'), /Authorization/);
  await request('/api/stations', 401);
  await send('register', 202, {email: uninvited, role: 'admin'});
  assert.equal(mail.length, 0);
  await send('login', 401, {email: uninvited, password});
  await send('login', 401, {email: adminA, password});

  await send('register', 202, {email: adminA.toUpperCase()});
  const firstOtp = lastOtp();
  await send('resend-otp', 202, {email: adminA});
  assert.equal(mail.length, 1, 'resend cooldown must prevent another email');
  const wrongOtp = firstOtp === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) await send('verify-otp', 400, {email: adminA, otp: wrongOtp, password});
  await send('verify-otp', 400, {email: adminA, otp: firstOtp, password});
  await db.exec(`UPDATE dashboard_admin SET otp_resend_at=now() - interval '1 second' WHERE admin_id=1`);
  await send('resend-otp', 202, {email: adminA});
  assert.equal(mail.length, 2);
  const newOtp = lastOtp();
  assert.notEqual(newOtp, firstOtp);
  await send('verify-otp', 400, {email: adminA, otp: firstOtp, password});
  await send('verify-otp', 200, {email: adminA, otp: newOtp, password});
  await send('verify-otp', 400, {email: adminA, otp: newOtp, password});
  assert.match(mail.at(-1).subject, /เปิดใช้งาน/);

  smtpFailure = true;
  await send('register', 202, {email: adminB});
  assert.equal((await db.query('SELECT otp_expires_at FROM dashboard_admin WHERE admin_id=2')).rows[0].otp_expires_at, null);
  smtpFailure = false;
  await db.exec(`UPDATE dashboard_admin SET otp_resend_at=now() - interval '1 second' WHERE admin_id=2`);
  await send('resend-otp', 202, {email: adminB});
  await db.exec(`UPDATE dashboard_admin SET otp_expires_at=now() - interval '1 second' WHERE admin_id=2`);
  await send('verify-otp', 400, {email: adminB, otp: lastOtp(), password});
  await db.exec(`UPDATE dashboard_admin SET otp_resend_at=now() - interval '1 second' WHERE admin_id=2`);
  await send('resend-otp', 202, {email: adminB});
  await send('verify-otp', 200, {email: adminB, otp: lastOtp(), password});

  await send('login', 401, {email: adminA, password: 'wrong password'});
  const a = (await send('login', 200, {email: adminA, password})).token;
  assert.match(mail.at(-1).subject, /เข้าสู่ระบบ/);
  smtpFailure = true;
  const b = (await send('login', 200, {email: adminB, password})).token;
  smtpFailure = false;
  const sessionA = {token: a};
  const sessionB = {token: b};
  const bridge = {token: bridgeKey};
  const profile = (await request('/api/auth/me', 200, sessionA)).admin;
  assert.deepEqual(profile, {id: 1, email: adminA, role: 'admin'});
  await request('/api/auth/me', 401, {token: `${a.slice(0, -2)}xx.invalid`});
  const ids = result => result.stations.map(station => station.station_id);
  assert.deepEqual(ids(await request('/api/stations', 200, sessionA)), [1, 2]);
  assert.deepEqual(ids(await request('/api/stations', 200, sessionB)), [2, 3]);
  assert.deepEqual(ids(await request('/api/stations?after_id=1', 200, sessionA)), [2]);
  assert.equal((await request('/api/stations/2', 200, sessionB)).station_id, 2);
  for (const suffix of ['', '/dashboard', '/analytics', '/tank', '/fill-sessions', '/refills']) {
    await request('/api/stations/3' + suffix, 404, sessionA);
    await request('/api/stations/2' + suffix, 200, sessionA);
  }
  const patch = {method: 'PATCH', data: {name: 'Updated shared', location: 'Test floor'}};
  await request('/api/stations/3', 404, {...sessionA, ...patch});
  assert.equal((await request('/api/stations/2', 200, {...sessionA, ...patch})).name, 'Updated shared');
  assert.equal((await request('/api/stations/2', 200, sessionB)).name, 'Updated shared');
  const dashboard = await request('/api/dashboard', 200, sessionA);
  assert.equal(Number(dashboard.current_state.station_count), 2);
  assert.equal(Number(dashboard.usage.recorded_volume_ml), 300);
  assert.equal(Number(dashboard.daily[0].recorded_volume_ml), 300);
  assert.deepEqual((await request('/api/devices', 200, sessionA)).devices.map(device => device.device_id), ['a-device', 'shared-device']);
  assert.deepEqual((await request('/api/devices?station_id=3', 200, sessionA)).devices, []);

  const payload = device_id => ({schema_version: 1, device_id, raw_payload: {readings: {water: 100}}});
  await request('/api/telemetry', 401, {...sessionA, data: payload('a-device')});
  await request('/api/stations', 401, bridge);
  await request('/api/telemetry', 401, bridge);
  const {forward} = await import('../../mqtt-bridge/forward.mjs');
  const firmwareMessage = Buffer.from(JSON.stringify({v: 1, node_id: 'a-device', boot_id: 'fixture', seq: 1, readings: {water: 100}}));
  const aSample = (await forward(firmwareMessage, {apiBase: base, bridgeKey})).sample_id;
  const bSample = (await request('/api/telemetry', 201, {...bridge, data: payload('b-device')})).sample.sample_id;
  await request(`/api/telemetry/${aSample}`, 200, bridge);
  await request(`/api/telemetry/${aSample}`, 200, sessionA);
  await request(`/api/telemetry/${bSample}`, 404, sessionA);
  assert.deepEqual((await request('/api/telemetry', 200, sessionA)).samples.map(item => item.device_id), ['a-device']);
  assert.deepEqual((await request('/api/telemetry?station_id=3&device_id=b-device', 200, sessionA)).samples, []);

  await db.exec('DELETE FROM dashboard_admin_station WHERE admin_id=1 AND dispenser_id=2');
  await request('/api/stations/2', 404, sessionA);
  await request('/api/stations/2', 200, sessionB);
  await request('/api/auth/logout', 200, {...sessionA, method: 'POST'});
  await request('/api/auth/me', 401, sessionA);
  await db.exec('UPDATE dashboard_admin_session SET expires_at=now()');
  await request('/api/auth/me', 401, sessionB);
  await db.exec('UPDATE dashboard_admin SET enabled=false WHERE admin_id=2');
  await send('login', 401, {email: adminB, password});
  await apply(db, '003-admin-auth.rollback.sql');
  assert.equal(Number((await db.query('SELECT count(*) FROM telemetry_sample')).rows[0].count), 2);
  assert.equal(Number((await db.query('SELECT count(*) FROM dispenser')).rows[0].count), 3);
  assert.equal((await db.query("SELECT to_regclass('dashboard_admin') AS admin_table")).rows[0].admin_table, null);
});

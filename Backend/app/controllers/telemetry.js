'use strict';

const telemetry = require('../models/telemetry.js');
const {dateRange} = require('../utils/time.js');
const {isJson, isObject, json, readBody} = require('../utils/json.js');

exports.list = async (pool, res, url, adminId) => {
  const limitText = url.searchParams.get('limit') ?? '20';
  if (!/^\d{1,3}$/.test(limitText) || +limitText < 1 || +limitText > 100) {
    json(res, 400, {error: 'limit_must_be_1_to_100'}); return;
  }
  const device = url.searchParams.get('device_id');
  const stationId = url.searchParams.get('station_id');
  if (stationId !== null && (!/^\d{1,10}$/.test(stationId) || +stationId < 1 || +stationId > 2147483647)) {
    json(res, 400, {error: 'invalid_station_id'});return;
  }
  const range = dateRange(url);
  const samples = await telemetry.list(pool, adminId, {device, limit: +limitText, range, stationId});
  return json(res, 200, {samples, range});
};

exports.read = async (pool, res, id, {admin}) => {
  if (!admin) return json(res, 401, {error: 'authentication_required'});
  if (id.length > 19 || BigInt(id) < 1n ||
      BigInt(id) > 9223372036854775807n) {
    return json(res, 400, {error: 'invalid_sample_id'});
  }
  const sample = await telemetry.readForAdmin(pool, admin.id, id);
  return json(res, sample ? 200 : 404,
    sample || {error: 'sample_not_found'});
};

exports.history = async (pool, res, url, adminId, stationId, kind) => {
  if (!/^[1-9]\d{0,9}$/.test(stationId) ||
      Number(stationId) > 2147483647) {
    return json(res, 400, {error: 'invalid_station_id'});
  }

  const {rows} = await pool.query(`
    SELECT 1 FROM public.dashboard_admin_station
    WHERE admin_id=$1 AND dispenser_id=$2
  `, [adminId, stationId]);
  if (!rows.length) {
    return json(res, 404, {error: 'station_not_found'});
  }

  const {page} = require('../utils/time.js');
  const range = dateRange(url);
  const paging = page(url);
  const history = await telemetry.history(
    pool, adminId, kind, stationId, range, paging);

  return json(res, 200, {
    history,
    range,
    ...paging,
    filtered_by: 'received_at',
  });
};

async function notifyBottleFill(pool, sample, payload, sendMail) {
  const event = payload.event;
  const bootId = payload.boot_id;
  if (payload.test_data === true || payload.node_id !== sample.device_id ||
      event?.type !== 'SUMMARY' || event.stop_reason !== 'BOTTLE_REMOVED' ||
      event.volume_source !== 'FLOW' || !Number.isFinite(event.volume_ml) ||
      event.volume_ml <= 0 || event.volume_ml > 100000 ||
      typeof bootId !== 'string' || !/^[0-9a-f]{8}$/i.test(bootId) ||
      !Number.isSafeInteger(event.session_no) || event.session_no < 1) return;

  const recipients = await telemetry.claimBottleFillRecipients(
    pool, sample.device_id, bootId.toLowerCase(),
    event.session_no, sample.dispenser_id);
  for (const {email, station_name: stationName} of recipients) {
    try {
      await sendMail(email, 'AdaptiveWaterStation | Bottle filled',
        `Station: ${stationName}\nA filled bottle was removed.\nWater dispensed: ${event.volume_ml.toFixed(1)} mL`);
    } catch (error) {
      console.error('Bottle fill email delivery failed', error?.responseCode || error?.code || 'SMTP_ERROR');
    }
  }
}

exports.ingest = async (pool, req, res, sendMail) => {
  if (!isJson(req)) {
    req.resume(); json(res, 415, {error: 'use_application_json'}); return;
  }
  const message = await readBody(req);
  const allowed = new Set(['schema_version', 'device_id', 'measured_at', 'raw_payload', 'payload']);
  const payload = message?.raw_payload ?? message?.payload;
  if (!isObject(message) || Object.keys(message).some(key => !allowed.has(key)) ||
      message.schema_version !== 1 || typeof message.device_id !== 'string' ||
      message.device_id.length < 1 || message.device_id.length > 128 ||
      !isObject(payload) || ('raw_payload' in message && 'payload' in message)) {
    json(res, 400, {error: 'invalid_message', expected: {schema_version: 1, device_id: 'registered-device-id', measured_at: null, raw_payload: {test_data: true, demo_value: 42}}}); return;
  }
  const measured = message.measured_at ?? null;
  if (measured !== null && (typeof measured !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/.test(measured) ||
      !Number.isFinite(Date.parse(measured)))) {
    json(res, 400, {error: 'measured_at_must_be_ISO8601_with_timezone_or_null'}); return;
  }
  const result = await telemetry.ingest(pool, {
    deviceId: message.device_id,
    measured,
    payload,
  });
  const {sample, duplicate, finalized} = result;

  res.setHeader('Location', `/api/telemetry/${sample.sample_id}`);
  json(res, duplicate ? 200 : 201, {
    stored: true,
    duplicate,
    sample,
    fill_session: result.fill ?? null,
  });

  // Runs only after COMMIT and only on first finalization.
  if (finalized && typeof sendMail === 'function') {
    void notifyBottleFill(pool, sample, sample.raw_payload, sendMail)
      .catch(error => {
        console.error('Bottle fill notification failed',
          error?.code || error?.name);
      });
  }
};
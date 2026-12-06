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

exports.read = async (pool, res, id, {bridgeRead, admin}) => {
  if (id.length > 19 || BigInt(id) > 9223372036854775807n) {
    return json(res, 400, {error: 'invalid_sample_id'});
  }
  const sample = bridgeRead
    ? await telemetry.readForBridge(pool, id)
    : await telemetry.readForAdmin(pool, admin.id, id);
  return json(res, sample ? 200 : 404, sample || {error: 'sample_not_found'});
};

exports.ingest = async (pool, req, res) => {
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
  const sample = await telemetry.ingest(pool, {deviceId: message.device_id, measured, payload});
  res.setHeader('Location', `/api/telemetry/${sample.sample_id}`);
  return json(res, 201, {stored: true, sample});
};

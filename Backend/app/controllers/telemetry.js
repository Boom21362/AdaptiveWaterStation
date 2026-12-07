'use strict';

const telemetry = require('../models/telemetry.js');
const {dateRange} = require('../utils/time.js');
const {isJson, isObject, json, readBody} = require('../utils/json.js');
const {randomUUID} = require('node:crypto');
const bottleMail = require('../models/bottle-mail.js');

let kickBottleMailWorker = () => {};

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

exports.ingest = async (pool, req, res, bottleMailEnabled) => {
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
    if (Object.hasOwn(payload, 'readings')) {
    if (!isObject(payload.readings)) {
      return json(res, 400, {error: 'readings_must_be_object'});
    }

    const readings = payload.readings;
    if (Object.hasOwn(readings, 'spill_detected') &&
        readings.spill_detected !== null &&
        typeof readings.spill_detected !== 'boolean') {
      return json(res, 400, {
        error: 'spill_detected_must_be_boolean_or_null',
      });
    }
  }

  const measured = message.measured_at ?? null;
  if (measured !== null && (
    typeof measured !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/.test(measured) ||
    !Number.isFinite(Date.parse(measured))
  )) {
    return json(res, 400, {
      error: 'measured_at_must_be_ISO8601_with_timezone_or_null',
    });
  }

  let bottleEvent = null;

  const isPresence = payload.event?.type === 'PRESENCE';
  const isBottleRemoved =
    payload.event?.type === 'BOTTLE_REMOVED' ||
    (payload.event?.type === 'SUMMARY' &&
     payload.event?.stop_reason === 'BOTTLE_REMOVED');

  if (isPresence || isBottleRemoved) {
    const sessionNo = payload.event.session_no;

    if (!Number.isInteger(sessionNo) ||
        sessionNo < 1 || sessionNo > 4294967295 ||
        payload.node_id !== message.device_id) {
      return json(res, 400, {error: 'invalid_bottle_event'});
    }

    bottleEvent = {
      type: isPresence ? 'PRESENCE' : 'BOTTLE_REMOVED',
      sessionNo,
    };
  }

  const result = await telemetry.ingest(pool, {
    deviceId: message.device_id,
    measured,
    payload,
    bottleEvent: bottleMailEnabled ? bottleEvent : null,
  });
  const {sample, duplicate, mailQueued} = result;

  res.setHeader('Location', `/api/telemetry/${sample.sample_id}`);
  json(res, duplicate ? 200 : 201, {
    stored: true,
    duplicate,
    sample,
    fill_session: result.fill ?? null,
  });

  if (mailQueued) {
    kickBottleMailWorker();
  }
};

exports.startBottleMailWorker = (pool, sendMail) => {
  if (typeof sendMail !== 'function') {
    throw new Error('sendMail is required');
  }

  let stopping = false;
  let running = false;
  let active = Promise.resolve();

  function kick() {
    if (stopping || running) return active;
    running = true;

    active = (async () => {
      for (let count = 0; count < 10 && !stopping; count++) {
        const job = await bottleMail.claim(pool, randomUUID());
        if (!job) break;

        try {
          if (!await bottleMail.recipientAllowed(pool, job)) {
            await bottleMail.finish(
              pool, job, 'SKIPPED', 'RECIPIENT_NO_LONGER_AUTHORIZED');
            continue;
          }

          await sendMail(
            job.recipient_email,
            'AdaptiveWaterStation | Water dispensing detected',
            [
              'Water dispensing detected.',
              `Station: ${job.station_name}`,
              'The bottle was detected and subsequently removed.',
            ].join('\n')
          );

          await bottleMail.finish(pool, job, 'SENT');
        } catch (error) {
          const code = String(
            error?.responseCode || error?.code || 'MAIL_ERROR'
          ).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);

          await bottleMail.retry(pool, job, code);
          console.error('Bottle email will retry:', {
            mail_id: job.mail_id,
            code,
          });
        }
      }
    })()
      .catch(error => {
        console.error('Bottle email worker failed:',
          error?.code || error?.name);
      })
      .finally(() => {
        running = false;
      });

    return active;
  }

  kickBottleMailWorker = () => {
    void kick();
  };

  const timer = setInterval(() => {
    void kick();
  }, 30_000);
  timer.unref();

  void kick();

  return async function stop() {
    stopping = true;
    kickBottleMailWorker = () => {};
    clearInterval(timer);
    await active;
  };
};
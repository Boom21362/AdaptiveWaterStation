'use strict';

const {isDeepStrictEqual} = require('node:util');

const fields = `
  t.sample_id,t.device_id,
  coalesce(t.dispenser_id,d.dispenser_id) AS dispenser_id,
  t.boot_id,t.seq,t.measured_at,t.received_at,t.raw_payload
`;

const bottleMail = require('./bottle-mail.js');

function fail(status, message) {
  throw Object.assign(new Error(message), {status});
}

function uint32(value) {
  return Number.isInteger(value) &&
    value >= 0 && value <= 4294967295;
}

function normalizeBoot(value) {
  return /^[0-9a-f]{8}$/i.test(value)
    ? value.toLowerCase()
    : value;
}

function sourceIdentity(payload, deviceId) {
  if (Object.hasOwn(payload, 'node_id') &&
      payload.node_id !== deviceId) {
    fail(400, 'node_id_does_not_match_device_id');
  }

  if (!Object.hasOwn(payload, 'boot_id') &&
      !Object.hasOwn(payload, 'seq')) {
    return null;
  }

  if (typeof payload.boot_id !== 'string' ||
      !payload.boot_id.trim() ||
      payload.boot_id.length > 128 ||
      !uint32(payload.seq)) {
    fail(400, 'invalid_source_identity');
  }

  return {
    boot: normalizeBoot(payload.boot_id),
    seq: payload.seq,
  };
}

// Transport metadata can change between retries.
function measurementContent(payload) {
  const result = {...payload};
  delete result.attempt;
  delete result.diag;

  if (typeof result.boot_id === 'string') {
    result.boot_id = normalizeBoot(result.boot_id);
  }
  return result;
}

function summaryEvent(payload, source) {
  if (payload.event?.type !== 'SUMMARY') return null;

  const event = payload.event;
  if (!source || !uint32(event.session_no) ||
      event.session_no < 1) {
    fail(400, 'invalid_summary_identity');
  }

  const reasons = [
    'AI_FULL', 'MASS_TARGET', 'BOTTLE_REMOVED',
    'NOT_A_BOTTLE', 'ALREADY_FULL', 'AI_UNAVAILABLE',
    'UNCERTAIN', 'NO_FLOW', 'TIMEOUT', 'FAULT',
  ];

  if (!reasons.includes(event.stop_reason)) {
    fail(400, 'invalid_stop_reason');
  }

  if (event.volume_ml !== null &&
      (!Number.isFinite(event.volume_ml) ||
       event.volume_ml < 0 ||
       event.volume_ml > 100000)) {
    fail(400, 'invalid_volume_ml');
  }

  if (event.volume_source !== null &&
      !['FLOW', 'TIMER', 'MASS'].includes(event.volume_source)) {
    fail(400, 'invalid_volume_source');
  }

  if (event.volume_ml !== null &&
      event.volume_source === null) {
    fail(400, 'volume_source_required');
  }

  if (event.duration_ms != null &&
      (!Number.isInteger(event.duration_ms) ||
       event.duration_ms < 0 ||
       event.duration_ms > 86400000)) {
    fail(400, 'invalid_duration_ms');
  }

  return event;
}

async function finalizeSummary(client, sample, event) {
  await client.query(`
    INSERT INTO public.system_status(dispenser_id)
    VALUES ($1)
    ON CONFLICT (dispenser_id) DO NOTHING
  `, [sample.dispenser_id]);

  // Serialize session finalization and balance changes per station.
  await client.query(`
    SELECT dispenser_id
    FROM public.system_status
    WHERE dispenser_id=$1
    FOR UPDATE
  `, [sample.dispenser_id]);

  const identity = [
    sample.device_id,
    sample.boot_id,
    event.session_no,
  ];

  await client.query(`
    INSERT INTO public.fill_session
      (dispenser_id,device_id,boot_id,session_no,started_at)
    VALUES ($1,$2,$3,$4,NULL)
    ON CONFLICT (device_id,boot_id,session_no)
      WHERE device_id IS NOT NULL
        AND boot_id IS NOT NULL
        AND session_no IS NOT NULL
    DO NOTHING
  `, [sample.dispenser_id, ...identity]);

  const {rows: [fill]} = await client.query(`
    SELECT *
    FROM public.fill_session
    WHERE device_id=$1 AND boot_id=$2 AND session_no=$3
    FOR UPDATE
  `, identity);

  if (fill.dispenser_id !== sample.dispenser_id) {
    fail(409, 'session_station_conflict');
  }

  // Same session reported with another telemetry seq.
  if (fill.summary_sample_id !== null) {
    const {rows: [previous]} = await client.query(`
      SELECT device_id,boot_id,measured_at,raw_payload
      FROM public.telemetry_sample
      WHERE sample_id=$1
    `, [fill.summary_sample_id]);

    if (!previous ||
        previous.device_id !== sample.device_id ||
        previous.boot_id !== sample.boot_id ||
        !isDeepStrictEqual(previous.raw_payload.event, event) ||
        !isDeepStrictEqual(previous.measured_at, sample.measured_at)) {
      fail(409, 'summary_conflicts_with_finalized_session');
    }

    return {fill, finalized: false};
  }

  const {rows: [saved]} = await client.query(`
    UPDATE public.fill_session f
    SET started_at=coalesce(
          f.started_at,
          (
            SELECT min(t.measured_at)
            FROM public.telemetry_sample t
            WHERE t.device_id=$2
              AND t.boot_id=$3
              AND t.dispenser_id=$4
              AND t.raw_payload #>> '{event,type}'='PRESENCE'
              AND t.raw_payload #> '{event,session_no}'
                    =to_jsonb($5::bigint)
              AND (
                $6::timestamptz IS NULL
                OR t.measured_at <= $6
              )
          ),
          CASE
            WHEN $6::timestamptz IS NOT NULL
              AND $7::bigint IS NOT NULL
            THEN $6::timestamptz -
              ($7::double precision * interval '1 millisecond')
          END
        ),
        ended_at=$6,
        volume_ml=$8,
        volume_source=$9,
        summary_sample_id=$10
    WHERE fill_id=$1 AND summary_sample_id IS NULL
    RETURNING *
  `, [
    fill.fill_id,
    sample.device_id,
    sample.boot_id,
    sample.dispenser_id,
    event.session_no,
    sample.measured_at,
    event.duration_ms ?? null,
    event.volume_ml,
    event.volume_source,
    sample.sample_id,
  ]);

  if (event.volume_ml !== 0) {
    // Unknown/ambiguous balance remains unknown; never clamp to zero.
    await client.query(`
      WITH balance AS (
        SELECT s.dispenser_id,
          CASE
            WHEN s.remaining_water_ml IS NOT NULL
              AND $2::numeric IS NOT NULL
              AND $3::timestamptz IS NOT NULL
              AND $3 >= s.water_updated_at
              AND s.remaining_water_ml >= $2
              AND NOT EXISTS (
                SELECT 1
                FROM public.tank_refill r
                WHERE r.dispenser_id=s.dispenser_id
                  AND r.refilled_at >= $3
              )
            THEN s.remaining_water_ml-$2
            ELSE NULL
          END AS remaining
        FROM public.system_status s
        WHERE s.dispenser_id=$1
      )
      UPDATE public.system_status s
      SET remaining_water_ml=b.remaining,
          water_updated_at=CASE
            WHEN b.remaining IS NOT NULL THEN $3::timestamptz
            ELSE NULL
          END
      FROM balance b
      WHERE s.dispenser_id=b.dispenser_id
    `, [
      sample.dispenser_id,
      event.volume_ml,
      sample.measured_at,
    ]);
  }

  return {fill: saved, finalized: true};
}

// Handles ordinary telemetry and event-bearing telemetry.
exports.ingest = async (pool, {deviceId, measured, payload, bottleEvent = null}) => {
  const source = sourceIdentity(payload, deviceId);
  const event = summaryEvent(payload, source);

  if (payload.measured_at != null &&
      (typeof payload.measured_at !== 'string' ||
       !Number.isFinite(Date.parse(payload.measured_at)) ||
       measured === null ||
       Date.parse(payload.measured_at) !== Date.parse(measured))) {
    fail(400, 'payload_timestamp_mismatch');
  }

  const client = await pool.connect();

  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');

    const {rows: [device]} = await client.query(`
      SELECT dispenser_id,is_simulated
      FROM public.device
      WHERE device_id=$1
      FOR SHARE
    `, [deviceId]);

    if (!device) fail(422, 'device_not_registered');

    const {rows: [inserted]} = await client.query(`
      INSERT INTO public.telemetry_sample
        (device_id,measured_at,raw_payload)
      VALUES ($1,$2,$3::jsonb)
      ON CONFLICT (device_id,boot_id,seq)
        WHERE boot_id IS NOT NULL AND seq IS NOT NULL
      DO NOTHING
      RETURNING *
    `, [deviceId, measured, JSON.stringify(payload)]);

    if (!inserted) {
      const {rows: [existing]} = await client.query(`
        SELECT *
        FROM public.telemetry_sample
        WHERE device_id=$1 AND boot_id=$2 AND seq=$3
      `, [deviceId, source.boot, source.seq]);

      if (!existing ||
          !isDeepStrictEqual(
            measurementContent(existing.raw_payload),
            measurementContent(payload)
          )) {
        fail(409, 'source_identity_content_conflict');
      }

      await client.query('COMMIT');
      return {
        sample: existing,
        duplicate: true,
        finalized: false,
        mailQueued: false,
      };
    }

    let result = {finalized: false};
    let mailQueued = false;

    // Ordinary telemetry stops here: no fill/balance side effects.
    if (event &&
        payload.test_data !== true &&
        !device.is_simulated) {
      result = await finalizeSummary(client, inserted, event);
    }

    if (bottleEvent &&
        payload.test_data !== true &&
        !device.is_simulated) {
      await bottleMail.recordEvent(client, inserted, bottleEvent);
      mailQueued = true;
    }

    await client.query('COMMIT');

    return {
      sample: inserted,
      duplicate: false,
      mailQueued,
      ...result,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
};

exports.list = async (
  pool, adminId, {device, limit, range, stationId}
) => {
  const {rows} = await pool.query(`
    SELECT ${fields}
    FROM public.telemetry_sample t
    JOIN public.device d USING(device_id)
    WHERE ($1::text IS NULL OR t.device_id=$1)
      AND (
        $2::integer IS NULL
        OR coalesce(t.dispenser_id,d.dispenser_id)=$2
      )
      AND ($3::timestamptz IS NULL OR t.received_at >= $3)
      AND ($4::timestamptz IS NULL OR t.received_at < $4)
      AND EXISTS (
        SELECT 1
        FROM public.dashboard_admin_station a
        WHERE a.admin_id=$5
          AND a.dispenser_id=
              coalesce(t.dispenser_id,d.dispenser_id)
      )
    ORDER BY t.received_at DESC,t.sample_id DESC
    LIMIT $6
  `, [
    device, stationId,
    range.from, range.to_exclusive,
    adminId, limit,
  ]);

  return rows;
};

exports.readForAdmin = async (pool, adminId, id) => {
  const {rows} = await pool.query(`
    SELECT ${fields}
    FROM public.telemetry_sample t
    JOIN public.device d USING(device_id)
    WHERE t.sample_id=$1
      AND EXISTS (
        SELECT 1
        FROM public.dashboard_admin_station a
        WHERE a.admin_id=$2
          AND a.dispenser_id=
              coalesce(t.dispenser_id,d.dispenser_id)
      )
  `, [id, adminId]);

  return rows[0];
};

exports.history = async (
  pool, adminId, kind, stationId, range, paging
) => {
  const mapping = {
    dht: [
      'sensor_reading_history',
      '(h.temp_c IS NOT NULL OR h.humidity_pct IS NOT NULL)',
    ],
    flow: [
      'sensor_reading_history',
      'h.flow_pulse_count IS NOT NULL',
    ],
    camera: ['camera_event_history', 'TRUE'],
    spill: [
      'sensor_reading_history',
      'h.spill_reported',
    ],
  };

  if (!Object.hasOwn(mapping, kind)) {
    fail(400, 'invalid_history_kind');
  }

  const [view, filter] = mapping[kind];

  const {rows} = await pool.query(`
    SELECT h.*
    FROM public.${view} h
    WHERE h.dispenser_id=$1
      AND (${filter})
      AND ($2::timestamptz IS NULL OR h.received_at >= $2)
      AND ($3::timestamptz IS NULL OR h.received_at < $3)
      AND EXISTS (
        SELECT 1
        FROM public.dashboard_admin_station a
        WHERE a.admin_id=$4
          AND a.dispenser_id=h.dispenser_id
      )
    ORDER BY h.received_at DESC,h.sample_id DESC
    LIMIT $5 OFFSET $6
  `, [
    stationId,
    range.from,
    range.to_exclusive,
    adminId,
    paging.limit,
    paging.offset,
  ]);

  return rows;
};

exports.claimBottleFillRecipients = async (
  pool, deviceId, bootId, sessionNo, dispenserId
) => {
  const {rows} = await pool.query(`
    WITH claimed AS (
      INSERT INTO bottle_fill_notification(device_id,boot_id,session_no)
      VALUES ($1,$2,$3)
      ON CONFLICT (device_id,boot_id,session_no) DO NOTHING
      RETURNING device_id
    )
    SELECT a.email,station.name AS station_name
    FROM claimed
    JOIN dispenser station ON station.dispenser_id=$4
    JOIN dashboard_admin_station assignment
      ON assignment.dispenser_id=station.dispenser_id
    JOIN dashboard_admin a USING(admin_id)
    WHERE a.enabled
  `, [deviceId, bootId, sessionNo, dispenserId]);
  return rows;
};
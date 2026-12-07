'use strict';

const columns = `
  d.dispenser_id AS station_id,
  d.name,d.location,d.tank_capacity_ml,
  operation.operation_status,
  NULL::numeric(12,2) AS remaining_water_ml,
  NULL::timestamptz AS water_updated_at,
  activity.last_seen_at,
  spill.spill_detected,
  spill.spill_measured_at,
  spill.spill_received_at,
  spill.spill_device_id,
  spill.spill_sample_id
`;

const activityJoin = `
  LEFT JOIN LATERAL (
    SELECT t.received_at AS last_seen_at
    FROM public.telemetry_sample t
    JOIN public.device td USING(device_id)
    WHERE coalesce(t.dispenser_id,td.dispenser_id)=d.dispenser_id
    ORDER BY t.received_at DESC,t.sample_id DESC
    LIMIT 1
  ) activity ON true
`;

const operationJoin = `
  LEFT JOIN LATERAL (
    SELECT CASE WHEN state IN ('STANDBY','DISPENSING') THEN state END AS operation_status
    FROM (
      SELECT t.raw_payload #>> '{readings,state}' AS state
      FROM public.telemetry_sample t
      JOIN public.device td USING(device_id)
      WHERE coalesce(t.dispenser_id,td.dispenser_id)=d.dispenser_id
        AND t.received_at BETWEEN now() - interval '60 seconds' AND now()
        AND t.raw_payload #>> '{readings,state}' IN ('STANDBY','DISPENSING','ERROR')
      ORDER BY t.received_at DESC,t.sample_id DESC
      LIMIT 1
    ) latest
  ) operation ON true
`;

const spillJoin = `
  LEFT JOIN LATERAL (
    SELECT
      CASE
        WHEN h.measured_at >= now() - interval '60 seconds'
         AND h.measured_at <= now()
         AND h.received_at >= now() - interval '60 seconds'
         AND h.received_at <= now()
        THEN h.spill_detected
        ELSE NULL
      END AS spill_detected,
      h.measured_at AS spill_measured_at,
      h.received_at AS spill_received_at,
      h.device_id AS spill_device_id,
      h.sample_id AS spill_sample_id
    FROM public.sensor_reading_history h
    WHERE h.dispenser_id=d.dispenser_id
      AND h.spill_reported
    ORDER BY coalesce(h.measured_at,h.received_at) DESC,
             h.received_at DESC,h.sample_id DESC
    LIMIT 1
  ) spill ON true
`;

async function list(pool, adminId, {limit, offset}, afterId) {
  const {rows} = await pool.query(`
    SELECT ${columns}
    FROM public.dispenser d
    ${activityJoin}
    ${operationJoin}
    ${spillJoin}
    WHERE EXISTS (
      SELECT 1
      FROM public.dashboard_admin_station a
      WHERE a.admin_id=$3 AND a.dispenser_id=d.dispenser_id
    )
      AND ($4::integer IS NULL OR d.dispenser_id > $4)
    ORDER BY d.dispenser_id
    LIMIT $1 OFFSET $2
  `, [limit, offset, adminId, afterId]);

  return rows;
}

async function find(pool, adminId, id) {
  const {rows} = await pool.query(`
    SELECT ${columns}
    FROM public.dispenser d
    ${activityJoin}
    ${operationJoin}
    ${spillJoin}
    WHERE d.dispenser_id=$1
      AND EXISTS (
        SELECT 1
        FROM public.dashboard_admin_station a
        WHERE a.admin_id=$2 AND a.dispenser_id=d.dispenser_id
      )
  `, [id, adminId]);

  return rows[0];
}

async function update(pool, adminId, id, changes) {
  const {rows} = await pool.query(`UPDATE dispenser SET name=CASE WHEN $2 THEN $3 ELSE name END,
    location=CASE WHEN $4 THEN $5 ELSE location END WHERE dispenser_id=$1 AND dispenser_id IN
    (SELECT dispenser_id FROM dashboard_admin_station WHERE admin_id=$6)
    RETURNING dispenser_id AS station_id,name,location,tank_capacity_ml`,
    [id, 'name' in changes, changes.name?.trim() ?? null, 'location' in changes, changes.location ?? null, adminId]);
  return rows[0];
}

async function usage(pool, adminId, id, range) {
  const args = [id, range.from, range.to_exclusive, adminId];
  const totals = await pool.query(`SELECT count(*) AS completed_cycle_count,
    count(*) FILTER(WHERE volume_ml IS NULL) AS unknown_volume_cycle_count,
    COALESCE(sum(volume_ml),0) AS recorded_volume_ml FROM fill_session
    WHERE ended_at IS NOT NULL AND ($1::integer IS NULL OR dispenser_id=$1)
    AND ($2::timestamptz IS NULL OR ended_at >= $2) AND ($3::timestamptz IS NULL OR ended_at < $3)
    AND dispenser_id IN (SELECT dispenser_id FROM dashboard_admin_station WHERE admin_id=$4)`, args);
  const daily = await pool.query(`SELECT (ended_at AT TIME ZONE 'Asia/Bangkok')::date::text AS day,
    count(*) AS completed_cycle_count,count(*) FILTER(WHERE volume_ml IS NULL) AS unknown_volume_cycle_count,
    COALESCE(sum(volume_ml),0) AS recorded_volume_ml FROM fill_session
    WHERE ended_at IS NOT NULL AND ($1::integer IS NULL OR dispenser_id=$1)
    AND ($2::timestamptz IS NULL OR ended_at >= $2) AND ($3::timestamptz IS NULL OR ended_at < $3)
    AND dispenser_id IN (SELECT dispenser_id FROM dashboard_admin_station WHERE admin_id=$4)
    GROUP BY 1 ORDER BY 1 DESC LIMIT 366`, args);
  return {usage: totals.rows[0], daily: daily.rows};
}

async function currentState(pool, adminId) {
  const {rows} = await pool.query(`SELECT count(*) AS station_count,
    count(*) FILTER(WHERE operation.operation_status='DISPENSING') AS dispensing_count,
    count(*) FILTER(WHERE operation.operation_status='STANDBY') AS standby_count,
    count(*) FILTER(WHERE operation.operation_status IS NULL) AS unknown_operation_count
    FROM public.dispenser d
    ${operationJoin}
    WHERE d.dispenser_id IN (SELECT dispenser_id FROM dashboard_admin_station WHERE admin_id=$1)`, [adminId]);
  return rows[0];
}

async function fillSessions(pool, adminId, id, range, {limit, offset}) {
  const {rows} = await pool.query(`
    SELECT fill_id,dispenser_id AS station_id,
      device_id,boot_id,session_no,started_at,ended_at,
      volume_ml,volume_source,summary_sample_id,
      summary_sample_id IS NOT NULL AS summary_received
    FROM public.fill_session
    WHERE dispenser_id=$1
      AND EXISTS (
        SELECT 1 FROM public.dashboard_admin_station a
        WHERE a.admin_id=$4
          AND a.dispenser_id=fill_session.dispenser_id)
      AND ($2::timestamptz IS NULL
           OR coalesce(ended_at,started_at) >= $2)
      AND ($3::timestamptz IS NULL
           OR coalesce(ended_at,started_at) < $3)
    ORDER BY coalesce(ended_at,started_at) DESC NULLS LAST,fill_id DESC
    LIMIT $5 OFFSET $6
  `, [id, range.from, range.to_exclusive, adminId, limit, offset]);
  return rows;
}

async function getSensorStatus(pool, adminId, stationId) {
  const { rows } = await pool.query(`
    SELECT sc.device_id, sc.channel_key, sc.name, sc.status,
           sc.reported_at AS last_seen_at
    FROM sensor_channel AS sc
    JOIN device AS d ON d.device_id = sc.device_id
    WHERE d.dispenser_id = $2
      AND EXISTS (
        SELECT 1
        FROM dashboard_admin_station AS das
        WHERE das.admin_id = $1 AND das.dispenser_id = d.dispenser_id
      )
    ORDER BY sc.device_id, sc.channel_key
  `, [adminId, stationId]);

  const tankProbeDevice = process.env.TANK_SENSOR_DEVICE_ID ?? null;
  const wetSignal = process.env.TANK_SENSOR_WET_VALUE;
  const {rows: readings} = await pool.query(`
    SELECT DISTINCT ON (reading.key)
          reading.key,
          t.raw_payload -> 'readings' -> reading.payload_key AS value
    FROM telemetry_sample AS t
    JOIN device AS d ON d.device_id = t.device_id
    CROSS JOIN (VALUES
      ('state', 'state'),
      ('valve_open', 'valve_open'),
      ('tank_level_pct', 'tank_level_pct'),
      ('tank_sensor_wet', 'tank_level_pct')
    ) AS reading(key, payload_key)
    WHERE COALESCE(t.dispenser_id, d.dispenser_id) = $2
      AND EXISTS (
        SELECT 1
        FROM dashboard_admin_station AS access
        WHERE access.admin_id = $1
        AND access.dispenser_id = COALESCE(t.dispenser_id, d.dispenser_id)
      )
      AND (
        (reading.key = 'state'
          AND t.raw_payload #>> '{readings,state}'
              IN ('STANDBY', 'DISPENSING', 'ERROR'))
        OR
        (reading.key = 'valve_open'
          AND jsonb_typeof(t.raw_payload #> '{readings,valve_open}') = 'boolean')
        OR
        (reading.key = 'tank_level_pct'
          AND jsonb_typeof(t.raw_payload #> '{readings,tank_level_pct}') = 'number'
          AND (t.raw_payload #> '{readings,tank_level_pct}')
            BETWEEN '0'::jsonb AND '100'::jsonb)
        OR
        (reading.key = 'tank_sensor_wet'
          AND t.device_id = $3
          AND NOT d.is_simulated
          AND t.raw_payload->'test_data' IS DISTINCT FROM 'true'::jsonb
          AND (t.raw_payload -> 'readings') ? reading.payload_key)
      )
    ORDER BY reading.key, t.received_at DESC, t.sample_id DESC
  `, [adminId, stationId, tankProbeDevice]);

  const stationReadings = {
    state: null, valve_open: null, tank_level_pct: null, tank_sensor_wet: null,
  };
  for (const {key, value} of readings) {
    if (key !== 'tank_sensor_wet') {
      stationReadings[key] = value;
    } else if ((wetSignal === '0' || wetSignal === '100') &&
               (value === 0 || value === 100)) {
      // Polarity belongs to the configured physical probe.
      stationReadings.tank_sensor_wet = value === Number(wetSignal);
    }
  }

  return {sensors: rows, station_readings: stationReadings};
}

module.exports = {list, find, update, usage, currentState, fillSessions, getSensorStatus};

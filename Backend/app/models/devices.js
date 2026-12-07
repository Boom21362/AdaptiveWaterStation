'use strict';

exports.list = async (pool, adminId, stationId) => {
  const {rows} = await pool.query(`
    SELECT d.device_id, d.dispenser_id, d.role, d.is_simulated,
           latest.sample_id AS latest_sample_id,
           latest.received_at AS latest_received_at,
           coalesce(sensors.readings, '{}'::jsonb) AS readings
    FROM public.device d
    LEFT JOIN LATERAL (
      SELECT t.sample_id, t.received_at
      FROM public.telemetry_sample t
      WHERE t.device_id = d.device_id
        AND coalesce(t.dispenser_id, d.dispenser_id) = d.dispenser_id
      ORDER BY t.received_at DESC, t.sample_id DESC
      LIMIT 1
    ) latest ON true
    LEFT JOIN LATERAL (
      SELECT jsonb_object_agg(
        r.key,
        jsonb_build_object(
          'value', r.value,
          'sample_id', r.sample_id,
          'measured_at', r.measured_at,
          'received_at', r.received_at
        )
      ) AS readings
      FROM (
        SELECT DISTINCT ON (e.key)
               e.key, e.value, t.sample_id,
               t.measured_at, t.received_at
        FROM public.telemetry_sample t
        CROSS JOIN LATERAL jsonb_each(
          CASE
            WHEN jsonb_typeof(t.raw_payload->'readings') = 'object'
            THEN t.raw_payload->'readings'
            ELSE '{}'::jsonb
          END
        ) e
        WHERE t.device_id = d.device_id
          AND coalesce(t.dispenser_id, d.dispenser_id) = d.dispenser_id
        ORDER BY e.key, t.received_at DESC, t.sample_id DESC
      ) r
    ) sensors ON true
    WHERE ($1::integer IS NULL OR d.dispenser_id = $1)
      AND EXISTS (
        SELECT 1 FROM public.dashboard_admin_station a
        WHERE a.admin_id = $2
          AND a.dispenser_id = d.dispenser_id
      )
    ORDER BY d.dispenser_id, d.device_id
  `, [stationId, adminId]);

  return rows;
};
'use strict';

exports.list = async (pool, adminId, stationId) => {
  const {rows} = await pool.query(`SELECT d.device_id, d.dispenser_id, d.role, d.is_simulated,
    t.sample_id AS latest_sample_id, t.received_at AS latest_received_at
    FROM device d LEFT JOIN LATERAL (
      SELECT sample_id, received_at FROM telemetry_sample WHERE device_id = d.device_id
      ORDER BY received_at DESC, sample_id DESC LIMIT 1
    ) t ON true WHERE ($1::integer IS NULL OR d.dispenser_id=$1)
    AND d.dispenser_id IN (SELECT dispenser_id FROM dashboard_admin_station WHERE admin_id=$2)
    ORDER BY d.device_id LIMIT 200`, [stationId, adminId]);
  return rows;
};

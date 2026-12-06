'use strict';

const fields = 'sample_id, device_id, measured_at, received_at, raw_payload';
const sampleFields = fields.split(', ').map(field => `t.${field}`).join(', ');

exports.list = async (pool, adminId, {device, limit, range, stationId}) => {
  const {rows} = await pool.query(`SELECT ${sampleFields} FROM telemetry_sample t JOIN device d USING (device_id)
    WHERE ($1::text IS NULL OR t.device_id = $1)
    AND ($3::timestamptz IS NULL OR t.received_at >= $3)
    AND ($4::timestamptz IS NULL OR t.received_at < $4)
    AND d.dispenser_id IN (SELECT dispenser_id FROM dashboard_admin_station WHERE admin_id=$5)
    AND ($6::integer IS NULL OR d.dispenser_id=$6)
    ORDER BY t.received_at DESC, t.sample_id DESC LIMIT $2`, [device, limit, range.from, range.to_exclusive, adminId, stationId]);
  return rows;
};

exports.readForBridge = async (pool, id) => {
  const {rows} = await pool.query(`SELECT ${fields} FROM telemetry_sample WHERE sample_id=$1`, [id]);
  return rows[0];
};

exports.readForAdmin = async (pool, adminId, id) => {
  const {rows} = await pool.query(`SELECT ${sampleFields} FROM telemetry_sample t JOIN device d USING (device_id)
            WHERE t.sample_id=$1 AND d.dispenser_id IN
            (SELECT dispenser_id FROM dashboard_admin_station WHERE admin_id=$2)`, [id, adminId]);
  return rows[0];
};

exports.ingest = async (pool, {deviceId, measured, payload}) => {
  const {rows} = await pool.query(`INSERT INTO telemetry_sample (device_id, measured_at, raw_payload)
    VALUES ($1, $2, $3::jsonb) RETURNING ${fields}`,
    [deviceId, measured, JSON.stringify(payload)]);
  return rows[0];
};

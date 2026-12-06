'use strict';

exports.findSession = async (pool, tokenHash, adminId) => {
  const {rows} = await pool.query(`SELECT a.admin_id, a.email FROM dashboard_admin_session s
    JOIN dashboard_admin a USING (admin_id) WHERE s.token_hash=$1 AND a.admin_id=$2
    AND s.expires_at > now() AND a.enabled`, [tokenHash, adminId]);
  return rows[0];
};

exports.findEnabledAdmin = async (pool, email) => {
  const {rows} = await pool.query(`SELECT admin_id, email, password_hash FROM dashboard_admin
    WHERE email=$1 AND enabled`, [email]);
  return rows[0];
};

exports.deleteExpiredSessions = pool =>
  pool.query('DELETE FROM dashboard_admin_session WHERE expires_at <= now()');

exports.saveSession = async (pool, {adminId, tokenHash, expiresAt, passwordHash}) => {
  const {rows} = await pool.query(`INSERT INTO dashboard_admin_session (token_hash,admin_id,expires_at)
    SELECT $1,admin_id,to_timestamp($3) FROM dashboard_admin
    WHERE admin_id=$2 AND enabled AND password_hash=$4 RETURNING admin_id`,
    [tokenHash, adminId, expiresAt, passwordHash]);
  return rows[0];
};

exports.deleteSession = (pool, tokenHash) =>
  pool.query('DELETE FROM dashboard_admin_session WHERE token_hash=$1', [tokenHash]);

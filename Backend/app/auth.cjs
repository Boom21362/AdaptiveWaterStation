'use strict';
const {createHash, randomUUID, timingSafeEqual} = require('node:crypto');
const jwt = require('jsonwebtoken');
const {passwordMatches, validPassword} = require('./password.cjs');

const issuer = 'adaptive-water-station';
const audience = 'station-admin';
const sessionSeconds = 3600;
const dummyPasswordHash = `${'00'.repeat(16)}:${'00'.repeat(64)}`;
const digest = text => createHash('sha256').update(text).digest('hex');
const bearer = req => /^Bearer ([A-Za-z0-9_.-]{1,2048})$/i.exec(req.headers.authorization || '')?.[1];
const profile = row => ({id: row.admin_id, email: row.email, role: 'admin'});

// A bounded, per-process limiter. Nginx replaces X-Real-IP on this loopback-only service.
function rateLimiter() {
  const counters = new Map();
  let nextCleanup = 0;
  return (key, max) => {
    const now = Date.now();
    if (now >= nextCleanup) {
      for (const [id, counter] of counters) if (counter.until <= now) counters.delete(id);
      nextCleanup = now + 60_000;
    }
    const counter = counters.get(key);
    if (!counter || counter.until <= now) {
      if (!counter && counters.size >= 10_000) return false;
      counters.set(key, {count: 1, until: now + 15 * 60_000});
      return true;
    }
    if (counter.count >= max) return false;
    counter.count++;
    return true;
  };
}

module.exports = function createAuth(pool, json, {jwtSecret, bridgeKey, sendMail}) {
  const allow = rateLimiter();
  const bridgeDigest = Buffer.from(digest(bridgeKey), 'hex');

  async function authenticate(req) {
    const token = bearer(req);
    if (!token) return null;
    let claims;
    try {
      claims = jwt.verify(token, jwtSecret, {algorithms: ['HS256'], issuer, audience});
    } catch {
      return null;
    }
    if (!claims || !/^[1-9]\d{0,9}$/.test(claims.sub || '') || Number(claims.sub) > 2147483647 || !claims.exp) return null;
    const tokenHash = digest(token);
    const {rows} = await pool.query(`SELECT a.admin_id, a.email FROM dashboard_admin_session s
      JOIN dashboard_admin a USING (admin_id) WHERE s.token_hash=$1 AND a.admin_id=$2
      AND s.expires_at > now() AND a.enabled`, [tokenHash, claims.sub]);
    return rows[0] ? {...profile(rows[0]), tokenHash} : null;
  }

  function isBridge(req) {
    const token = bearer(req);
    return Boolean(token && timingSafeEqual(bridgeDigest, Buffer.from(digest(token), 'hex')));
  }

  async function login(input, email, res) {
    if (!validPassword(input.password, 1)) return json(res, 400, {error: 'invalid_email_or_password'});
    const {rows} = await pool.query(`SELECT admin_id, email, password_hash FROM dashboard_admin
      WHERE email=$1 AND enabled`, [email]);
    const admin = rows[0];
    const matches = await passwordMatches(input.password, admin?.password_hash || dummyPasswordHash);
    if (!admin || !matches) return json(res, 401, {error: 'invalid_credentials'});
    const token = jwt.sign({}, jwtSecret, {algorithm: 'HS256', subject: String(admin.admin_id),
      jwtid: randomUUID(), issuer, audience, expiresIn: sessionSeconds});
    await pool.query('DELETE FROM dashboard_admin_session WHERE expires_at <= now()');
    const inserted = await pool.query(`INSERT INTO dashboard_admin_session (token_hash,admin_id,expires_at)
      SELECT $1,admin_id,to_timestamp($3) FROM dashboard_admin
      WHERE admin_id=$2 AND enabled AND password_hash=$4 RETURNING admin_id`,
    [digest(token), admin.admin_id, jwt.decode(token).exp, admin.password_hash]);
    if (!inserted.rows.length) return json(res, 401, {error: 'invalid_credentials'});
    json(res, 200, {token, expires_in: sessionSeconds, admin: profile(admin)});
    try {
      await sendMail(email, 'AdaptiveWaterStation | New sign-in', `Your administrator account was used to sign in at ${new Date().toISOString()}.`);
    } catch (error) {
      console.error('Admin email delivery failed', error?.responseCode || error?.code || 'SMTP_ERROR');
    }
  }

  async function handle(req, res, path, readBody) {
    const action = path.slice('/api/auth/'.length);
    if (action === 'me' || action === 'logout') {
      const method = action === 'me' ? 'GET' : 'POST';
      if (req.method !== method) {
        res.setHeader('Allow', method);
        return json(res, 405, {error: 'method_not_allowed'});
      }
      const admin = await authenticate(req);
      if (!admin) return json(res, 401, {error: 'authentication_required'});
      if (action === 'me') return json(res, 200, {admin: {id: admin.id, email: admin.email, role: admin.role}});
      await pool.query('DELETE FROM dashboard_admin_session WHERE token_hash=$1', [admin.tokenHash]);
      return json(res, 200, {logged_out: true});
    }
    if (action !== 'login') return json(res, 404, {error: 'not_found'});
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return json(res, 405, {error: 'method_not_allowed'});
    }
    const client = req.headers['x-real-ip'] || req.socket.remoteAddress;
    if (!allow(`${action}:${client}`, 30)) return json(res, 429, {error: 'too_many_requests'});
    if ((req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
      return json(res, 415, {error: 'use_application_json'});
    }
    const input = await readBody(req);
    const email = typeof input?.email === 'string' ? input.email.trim().toLowerCase() : '';
    if (email.length > 254 || !/^[\w.!#$%&'*+\/=?^`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(email)) {
      return json(res, 400, {error: 'invalid_email'});
    }
    if (!allow(`email:${email}`, 10)) return json(res, 429, {error: 'too_many_requests'});
    return login(input, email, res);
  }

  return {authenticate, handle, isBridge};
};

'use strict';

const auth = require('../models/auth.js');
const {digest, profile, sessionSeconds, sign} = require('../utils/admin-token.js');
const {passwordMatches, validPassword} = require('../utils/password.js');
const {isJson, json, readBody} = require('../utils/json.js');

const dummyPasswordHash = `${'00'.repeat(16)}:${'00'.repeat(64)}`;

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

module.exports = function createAuthController(pool, {jwtSecret, sendMail}, authenticate) {
  const allow = rateLimiter();

  async function login(input, email, res) {
    if (!validPassword(input.password, 1)) return json(res, 400, {error: 'invalid_email_or_password'});
    const admin = await auth.findEnabledAdmin(pool, email);
    const matches = await passwordMatches(input.password, admin?.password_hash || dummyPasswordHash);
    if (!admin || !matches) return json(res, 401, {error: 'invalid_credentials'});

    const {token, expiresAt} = sign(admin.admin_id, jwtSecret);
    await auth.deleteExpiredSessions(pool);
    const session = await auth.saveSession(pool, {adminId: admin.admin_id, tokenHash: digest(token),
      expiresAt, passwordHash: admin.password_hash});
    if (!session) return json(res, 401, {error: 'invalid_credentials'});
    json(res, 200, {token, expires_in: sessionSeconds, admin: profile(admin)});
    try {
      await sendMail(email, 'AdaptiveWaterStation | New sign-in', `Your administrator account was used to sign in at ${new Date().toISOString()}.`);
    } catch (error) {
      console.error('Admin email delivery failed', error?.responseCode || error?.code || 'SMTP_ERROR');
    }
  }

  return async (req, res, {action, method}) => {
    if (!method) return json(res, 404, {error: 'not_found'});
    if (req.method !== method) {
      res.setHeader('Allow', method);
      return json(res, 405, {error: 'method_not_allowed'});
    }

    if (action === 'me' || action === 'logout') {
      const admin = await authenticate(req);
      if (!admin) return json(res, 401, {error: 'authentication_required'});
      if (action === 'me') return json(res, 200, {admin: {id: admin.id, email: admin.email, role: admin.role}});
      await auth.deleteSession(pool, admin.tokenHash);
      return json(res, 200, {logged_out: true});
    }

    const client = req.headers['x-real-ip'] || req.socket.remoteAddress;
    if (!allow(`${action}:${client}`, 30)) return json(res, 429, {error: 'too_many_requests'});
    if (!isJson(req)) {
      return json(res, 415, {error: 'use_application_json'});
    }
    const input = await readBody(req);
    const email = typeof input?.email === 'string' ? input.email.trim().toLowerCase() : '';
    if (email.length > 254 || !/^[\w.!#$%&'*+\/=?^`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(email)) {
      return json(res, 400, {error: 'invalid_email'});
    }
    if (!allow(`email:${email}`, 10)) return json(res, 429, {error: 'too_many_requests'});
    return login(input, email, res);
  };
};

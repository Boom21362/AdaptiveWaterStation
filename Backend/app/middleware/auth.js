'use strict';

const {timingSafeEqual} = require('node:crypto');
const auth = require('../models/auth.js');
const {digest, profile, verify} = require('../utils/admin-token.js');
const {json} = require('../utils/json.js');

const bearer = req => /^Bearer ([A-Za-z0-9_.-]{1,2048})$/i.exec(req.headers.authorization || '')?.[1];

module.exports = function createAuth(pool, {jwtSecret, bridgeKey}) {
  const bridgeDigest = Buffer.from(digest(bridgeKey), 'hex');

  async function authenticate(req) {
    const token = bearer(req);
    if (!token) return null;
    let claims;
    try {
      claims = verify(token, jwtSecret);
    } catch {
      return null;
    }
    if (!claims || !/^[1-9]\d{0,9}$/.test(claims.sub || '') || Number(claims.sub) > 2147483647 || !claims.exp) return null;
    const tokenHash = digest(token);
    const admin = await auth.findSession(pool, tokenHash, claims.sub);
    return admin ? {...profile(admin), tokenHash} : null;
  }

  function isBridge(req) {
    const token = bearer(req);
    return Boolean(token && timingSafeEqual(bridgeDigest, Buffer.from(digest(token), 'hex')));
  }

  async function authorize(req, res, path, telemetryRoute) {
    if (telemetryRoute?.action === 'ingest') {
      if (isBridge(req)) return {};
      req.resume();
      json(res, 401, {error: 'bridge_authentication_required'});
      return null;
    }
    if (telemetryRoute?.action === 'read' && isBridge(req)) return {bridgeRead: true};
    if (!path.startsWith('/api/')) return {};

    const admin = await authenticate(req);
    if (admin) return {admin};
    req.resume();
    json(res, 401, {error: 'authentication_required'});
    return null;
  }

  return {authenticate, authorize};
};

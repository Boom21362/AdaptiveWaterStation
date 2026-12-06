'use strict';

const {createHash, randomUUID} = require('node:crypto');
const jwt = require('jsonwebtoken');

const issuer = 'adaptive-water-station';
const audience = 'station-admin';
const sessionSeconds = 3600;
const digest = text => createHash('sha256').update(text).digest('hex');
const profile = row => ({id: row.admin_id, email: row.email, role: 'admin'});

function verify(token, secret) {
  return jwt.verify(token, secret, {algorithms: ['HS256'], issuer, audience});
}

function sign(adminId, secret) {
  const token = jwt.sign({}, secret, {algorithm: 'HS256', subject: String(adminId),
    jwtid: randomUUID(), issuer, audience, expiresIn: sessionSeconds});
  return {token, expiresAt: jwt.decode(token).exp};
}

module.exports = {digest, profile, sessionSeconds, sign, verify};

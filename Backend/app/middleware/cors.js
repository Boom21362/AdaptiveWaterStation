'use strict';

const {json} = require('../utils/json.js');

module.exports = function createCors(allowedOrigins) {
  const origins = new Set(allowedOrigins || []);
  return (req, res) => {
    const origin = req.headers.origin;
    if (origin && !origins.has(origin) && origin !== `https://${req.headers.host}`) {
      req.resume(); json(res, 403, {error: 'dashboard_origin_not_allowed'}); return false;
    }
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    }
    if (req.method === 'OPTIONS') {req.resume();res.writeHead(204);res.end();return false;}
    return true;
  };
};

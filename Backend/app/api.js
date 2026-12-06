'use strict';

const createCors = require('./middleware/cors.js');
const createAuth = require('./middleware/auth.js');
const createAuthController = require('./controllers/auth.js');
const healthRoutes = require('./routes/health.js');
const deviceRoutes = require('./routes/devices.js');
const telemetryRoutes = require('./routes/telemetry.js');
const stationRoutes = require('./routes/stations.js');
const authRoutes = require('./routes/auth.js');
const health = require('./controllers/health.js');
const devices = require('./controllers/devices.js');
const telemetry = require('./controllers/telemetry.js');
const stations = require('./controllers/stations.js');
const {json} = require('./utils/json.js');

module.exports = function createHandler(pool, options = {}) {
  const cors = createCors(options.origins);
  const auth = createAuth(pool, options.auth);
  const handleAuth = createAuthController(pool, options.auth, auth.authenticate);

  return async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    try {
      if (!cors(req, res)) return;
      const url = new URL(req.url, 'http://localhost');
      const path = url.pathname;
      const method = req.method;
      if (req.method === 'GET' && options.assets?.has(path)) {
        const {type, content} = options.assets.get(path);
        res.writeHead(200, {'Content-Type': type, 'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
          'Referrer-Policy': 'no-referrer'});
        res.end(content);return;
      }

      const healthRoute = healthRoutes.match(method, path);
      if (healthRoute === 'service') return health.service(res);
      if (healthRoute === 'health') return await health.health(pool, res);

      const authRoute = authRoutes.match(path);
      if (authRoute) {
        await handleAuth(req, res, authRoute);
        req.resume();
        return;
      }

      const telemetryRoute = telemetryRoutes.match(method, path);
      const access = await auth.authorize(req, res, path, telemetryRoute);
      if (!access) return;

      const stationRoute = access.admin && stationRoutes.match(method, path);
      if (stationRoute) return await stations.handle(pool, req, res, url, access.admin.id, stationRoute);
      if (deviceRoutes.matches(method, path)) return await devices.list(pool, res, url, access.admin.id);

      if (telemetryRoute?.action === 'list') return await telemetry.list(pool, res, url, access.admin.id);
      if (telemetryRoute?.action === 'read') return await telemetry.read(pool, res, telemetryRoute.id, access);
      if (telemetryRoute?.action === 'ingest') return await telemetry.ingest(pool, req, res);

      req.resume();
      if (path === '/health' || path === '/api/devices' || path === '/api/telemetry') {
        res.setHeader('Allow', path === '/api/telemetry' ? 'GET, POST' : 'GET');
        json(res, 405, {error: 'method_not_allowed'}); return;
      }
      json(res, 404, {error: 'not_found'});
    } catch (error) {
      if (error.code === '23503') {json(res, 422, {error: 'device_not_registered'}); return;}
      if (error.code === '22007' || error.code === '22008') {json(res, 400, {error: 'invalid_timestamp'}); return;}
      if (error.status) {res.setHeader('Connection', 'close'); json(res, error.status, {error: error.message}); return;}
      console.error('Request failed:', error.code || error.name);
      json(res, 503, {error: 'database_unavailable'});
    }
  };
};

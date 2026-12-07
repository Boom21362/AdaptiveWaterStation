'use strict';

const express = require('express');
const createCors = require('./middleware/cors.js');
const createAuth = require('./middleware/auth.js');
const createAuthController = require('./controllers/auth.js');
const authRoutes = require('./routes/auth.js');
const stationRoutes = require('./routes/stations.js');
const health = require('./controllers/health.js');
const devices = require('./controllers/devices.js');
const telemetry = require('./controllers/telemetry.js');
const stations = require('./controllers/stations.js');
const {json} = require('./utils/json.js');

function requestUrl(req) {
  return new URL(req.originalUrl, 'http://localhost');
}

function methodNotAllowed(methods) {
  return (req, res) => {
    req.resume();
    res.setHeader('Allow', methods);
    return json(res, 405, {error: 'method_not_allowed'});
  };
}

function handleError(error, req, res, next) {
  if (res.headersSent) return next(error);

  if (error.code === '23503') {
    return json(res, 422, {error: 'device_not_registered'});
  }
  if (error.code === '22007' || error.code === '22008') {
    return json(res, 400, {error: 'invalid_timestamp'});
  }
  if (error.status) {
    res.setHeader('Connection', 'close');
    return json(res, error.status, {error: error.message});
  }

  console.error('Request failed:', {
    code: error.code || error.name,
    schema: error.schema,
    table: error.table,
    constraint: error.constraint,
    routine: error.routine,
  });
  return json(res, 503, {error: 'database_unavailable'});
}

module.exports = function createApp(pool, options = {}) {
  const app = express();
  const api = express.Router({caseSensitive: true, strict: true});
  const cors = createCors(options.origins);
  const auth = createAuth(pool, options.auth);
  const handleAuth = createAuthController(pool, options.auth, auth.authenticate);

  app.disable('x-powered-by');
  app.enable('case sensitive routing');
  app.enable('strict routing');

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (cors(req, res)) next();
  });

  for (const [route, {type, content}] of options.assets ?? []) {
    app.get(route, (req, res, next) => {
      if (req.method !== 'GET') return next();

      res.writeHead(200, {
        'Content-Type': type,
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        'Referrer-Policy': 'no-referrer',
      });
      res.end(content);
    });
  }

  app.get('/', (req, res, next) => {
    if (req.method !== 'GET') return next();
    return health.service(res);
  });

  app.route('/health')
    .head(methodNotAllowed('GET'))
    .get((req, res) => health.health(pool, res))
    .all(methodNotAllowed('GET'));

  api.all(/^\/auth\/.*$/, async (req, res) => {
    await handleAuth(req, res, authRoutes.match('/api' + req.path));
    req.resume();
  });

  api.post('/telemetry', async (req, res) => {
    const access = await auth.authorize(req, res, '/api/telemetry', {
      action: 'ingest',
    });
    if (access) return telemetry.ingest(pool, req, res, options.bottleMailEnabled === true);
  });

    api.route(/^\/telemetry\/([0-9]+)$/)
    .head((req, res, next) => next('route'))
    .get(async (req, res) => {
      const access = await auth.authorize(req, res, '/api' + req.path, {
        action: 'read',
      });
      if (access) return telemetry.read(pool, res, req.params[0], access);
    });

  api.use(async (req, res, next) => {
    const access = await auth.authorize(req, res, '/api' + req.path);
    if (!access) return;

    res.locals.adminId = access.admin.id;
    next();
  });

  api.route(/^\/stations\/([0-9]+)\/history\/(dht|flow|camera|spill)$/)
    .head(methodNotAllowed('GET'))
    .get((req, res) => telemetry.history(
      pool, res, requestUrl(req), res.locals.adminId,
      req.params[0], req.params[1]
    ))
    .all(methodNotAllowed('GET'));

  api.route('/telemetry')
    .head(methodNotAllowed('GET, POST'))
    .get((req, res) => telemetry.list(pool, res, requestUrl(req), res.locals.adminId))
    .all(methodNotAllowed('GET, POST'));

  api.route('/devices')
    .head(methodNotAllowed('GET'))
    .get((req, res) => devices.list(pool, res, requestUrl(req), res.locals.adminId))
    .all(methodNotAllowed('GET'));

  api.all(/^\/(?:stations(?:\/.*)?|dashboard)$/, (req, res, next) => {
    const route = stationRoutes.match(req.method, '/api' + req.path);
    if (!route) return next();

    return stations.handle(pool, req, res, requestUrl(req), res.locals.adminId, route);
  });

  app.use(/^\/api(?=\/)/, api);

  app.use((req, res) => {
    req.resume();
    return json(res, 404, {error: 'not_found'});
  });

  app.use(handleError);
  return app;
};

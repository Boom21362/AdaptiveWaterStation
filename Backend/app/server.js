const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const createPool = require('./config/database.js');
const createHandler = require('./api.js');
const authConfig = require('./config/auth.js');
async function main() {
  const local = process.argv.includes('--local');
  const port = local ? Number(process.env.LOCAL_PORT ?? '3000') : 3000;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('LOCAL_PORT must be an integer from 0 to 65535');
  }
  const bottleMailEnabled = !local && process.env.BOTTLE_MAIL_ENABLED === '1';
  const {pool, auth} = local ? await require('./config/local-preview.js')() : {
    auth: authConfig(process.env),
    pool: createPool(),
  };
  if (!local) pool.on('error', error => console.error('Pool error:', error.code));
  const originFile='/etc/embedded-backend/dashboard-origins.json';
  const origins = !local && fs.existsSync(originFile)?JSON.parse(fs.readFileSync(originFile,'utf8')):[];
  if (!Array.isArray(origins) || origins.some(origin => typeof origin !== 'string' || !/^https?:\/\//.test(origin) || new URL(origin).origin !== origin)) {
    throw new Error('dashboard-origins.json must contain exact http/https origins without paths');
  }
  const assets = new Map([
    ['/admin', ['admin.html', 'text/html']],
    ['/admin/', ['admin.html', 'text/html']],
    ['/admin/dashboard.js', ['dashboard.js', 'text/javascript']],
    ['/admin/dashboard.css', ['dashboard.css', 'text/css']]
  ].map(([route, [file, type]]) => [route, {
    type: `${type}; charset=utf-8`, content: fs.readFileSync(path.join(__dirname, 'public', file))
  }]));
  const server = http.createServer(createHandler(pool, {origins, auth, assets, bottleMailEnabled}));
  const {
    startBottleMailWorker,
  } = require('./controllers/telemetry.js');

  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  server.on('error', error => {console.error('Server error:', error.code); process.exit(1);});
  server.listen(port, '127.0.0.1', () => {
    const url = 'http://127.0.0.1:' + server.address().port;
    console.log('Telemetry backend listening on ' + url);
    if (local) console.log('Local admin: ' + url + '/admin (admin@example.test / local-preview-only)');
  });
  const stopBottleMailWorker = bottleMailEnabled
    ? startBottleMailWorker(pool, auth.sendMail)
    : async () => {};

  let shuttingDown = false;

  function shutdown() {
    if (shuttingDown) return;
    shuttingDown = true;

    const requestsFinished = new Promise(resolve => {
      server.close(resolve);
    });

    Promise.all([
      requestsFinished,
      stopBottleMailWorker(),
    ])
      .then(() => pool.end())
      .then(() => process.exit(0))
      .catch(error => {
        console.error('Shutdown failed:', error?.code || error?.name);
        process.exit(1);
      });

    setTimeout(() => process.exit(1), 10_000).unref();
  }
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

main().catch(error => {
  console.error('Backend startup failed:', error.message);
  process.exitCode = 1;
});

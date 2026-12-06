const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const createPool = require('./config/database.js');
const createHandler = require('./api.js');
const authConfig = require('./config/auth.js');
const auth = authConfig(process.env);
const pool = createPool();
pool.on('error', error => console.error('Pool error:', error.code));
const originFile='/etc/embedded-backend/dashboard-origins.json';
const origins = fs.existsSync(originFile)?JSON.parse(fs.readFileSync(originFile,'utf8')):[];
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
const server = http.createServer(createHandler(pool, {origins, auth, assets}));
server.requestTimeout = 15000;
server.headersTimeout = 10000;
server.on('error', error => {console.error('Server error:', error.code); process.exit(1);});
server.listen(3000, '127.0.0.1', () => console.log('Telemetry backend listening on 127.0.0.1:3000; database=embedded'));
function shutdown() {
  server.close(async () => {await pool.end(); process.exit(0);});
  setTimeout(() => process.exit(1), 10000).unref();
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);

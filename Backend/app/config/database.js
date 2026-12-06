'use strict';

const fs = require('node:fs');
const {Pool} = require('pg');

module.exports = function createPool() {
  const config = JSON.parse(fs.readFileSync('/etc/embedded-backend/database.json', 'utf8'));
  if (config.database !== 'embedded') throw new Error('Expected database embedded; run preflight first.');
  return new Pool({...config,
    ssl: {ca: fs.readFileSync('/etc/embedded-backend/rds-ca.pem', 'utf8'), rejectUnauthorized: true},
    max: 5, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30000,
    statement_timeout: 5000, query_timeout: 6000
  });
};

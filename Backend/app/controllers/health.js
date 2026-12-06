'use strict';

const {getDatabaseName} = require('../models/health.js');
const {json} = require('../utils/json.js');

exports.service = res =>
  json(res, 200, {service: 'embedded-api', health: '/health', api_version: 1});

exports.health = async (pool, res) => {
  const databaseName = await getDatabaseName(pool);
  json(res, 200, {status: 'ok', database: 'connected', database_name: databaseName});
};

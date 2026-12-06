'use strict';

const devices = require('../models/devices.js');
const {json} = require('../utils/json.js');

exports.list = async (pool, res, url, adminId) => {
  const stationId = url.searchParams.get('station_id');
  if (stationId !== null && (!/^\d{1,10}$/.test(stationId) || +stationId < 1 || +stationId > 2147483647)) {
    return json(res, 400, {error: 'invalid_station_id'});
  }
  const rows = await devices.list(pool, adminId, stationId);
  return json(res, 200, {devices: rows});
};

'use strict';

const stations = require('../models/stations.js');
const {dateRange, page} = require('../utils/time.js');
const {isJson, isObject, json, readBody} = require('../utils/json.js');

async function list(pool, res, url, adminId) {
  const paging = page(url);
  const afterId = url.searchParams.get('after_id');
  if (afterId !== null && (!/^\d{1,10}$/.test(afterId) || +afterId < 1 || +afterId > 2147483647 || paging.offset !== 0)) {
    return json(res, 400, {error: 'invalid_station_cursor'});
  }
  const rows = await stations.list(pool, adminId, paging, afterId);
  return json(res, 200, {stations: rows, ...paging});
}

async function update(pool, req, res, adminId, id) {
  if (!isJson(req)) {
    req.resume();
    return json(res, 415, {error: 'use_application_json'});
  }
  const changes = await readBody(req);
  if (!isObject(changes) || !Object.keys(changes).length ||
      Object.keys(changes).some(key => !['name', 'location'].includes(key)) ||
      ('name' in changes && (typeof changes.name !== 'string' || !changes.name.trim() || changes.name.length > 200)) ||
      ('location' in changes && changes.location !== null && (typeof changes.location !== 'string' || changes.location.length > 500))) {
    return json(res, 400, {error: 'only_name_and_location_can_be_updated'});
  }
  const station = await stations.update(pool, adminId, id, changes);
  if (!station) return json(res, 404, {error: 'station_not_found'});
  return json(res, 200, station);
}

async function handle(pool, req, res, url, adminId, route) {
  const {action, id, global, allow} = route;
  if (action === 'list') return list(pool, res, url, adminId);

  // Direct station requests check visibility before deciding how to respond.
  let station;
  if (id) {
    if (id.length > 10 || BigInt(id) < 1n || BigInt(id) > 2147483647n) {
      return json(res, 400, {error: 'invalid_station_id'});
    }
    station = await stations.find(pool, adminId, id);
    if (!station) return json(res, 404, {error: 'station_not_found'});
  }
  if (action === 'update') return update(pool, req, res, adminId, id);
  if (action === 'methodNotAllowed') {
    req.resume();
    res.setHeader('Allow', allow);
    return json(res, 405, {error: 'method_not_allowed'});
  }
  if (action === 'detail') return json(res, 200, station);
  if (action === 'tank') {
    return json(res, 200, {station_id: station.station_id, tank_capacity_ml: station.tank_capacity_ml,
      remaining_water_ml: station.remaining_water_ml, water_updated_at: station.water_updated_at});
  }
  if (action === 'sensors') {
    const result = await stations.getSensorStatus(pool, adminId, id);
    return json(res, 200, result);
  }

  const range = dateRange(url);
  if (action === 'dashboard' || action === 'analytics') {
    const usage = await stations.usage(pool, adminId, id, range);
    const scope = global ? {current_state: await stations.currentState(pool, adminId)} : {station};
    return json(res, 200, {...scope, range, ...usage, daily_limit: 366, daily_order: 'newest_first',
      notes: {cycles_are_not_confirmed_full_bottles: true, recorded_volume_excludes_unknown_volumes: true, current_state_is_not_date_filtered: true}});
  }
  const paging = page(url);
  if (action === 'refills') {
    const rows = await stations.refills(pool, adminId, id, range, paging);
    return json(res, 200, {refills: rows, range, ...paging, filtered_by: 'refilled_at'});
  }
  const rows = await stations.fillSessions(pool, adminId, id, range, paging);
  return json(res, 200, {fill_sessions: rows, range, ...paging, filtered_by: 'coalesce(ended_at,started_at)'});
}

module.exports = {handle};
'use strict';

const stationPath = /^\/api\/stations\/(\d+)(?:\/(dashboard|analytics|tank|fill-sessions|refills|sensors))?$/;

function match(method, path) {
  if (method === 'GET' && path === '/api/stations') return {action: 'list'};
  const station = stationPath.exec(path);
  const global = path === '/api/dashboard';
  if (!station && !global) return null;

  const id = station ? station[1] : null;
  const section = global ? 'dashboard' : station[2];
  const canPatch = id && !section;
  if (method === 'PATCH' && canPatch) return {action: 'update', id};
  if (method !== 'GET') return {action: 'methodNotAllowed', id, allow: canPatch ? 'GET, PATCH' : 'GET'};
  return {action: section || 'detail', id, global};
}

module.exports = {match};
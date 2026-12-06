'use strict';

const samplePath = /^\/api\/telemetry\/([0-9]+)$/;

exports.match = (method, path) => {
  if (path === '/api/telemetry') {
    if (method === 'GET') return {action: 'list'};
    if (method === 'POST') return {action: 'ingest'};
  }
  if (method === 'GET') {
    const sample = samplePath.exec(path);
    if (sample) return {action: 'read', id: sample[1]};
  }
  return null;
};

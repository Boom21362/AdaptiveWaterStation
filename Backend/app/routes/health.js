'use strict';

exports.match = (method, path) => {
  if (method !== 'GET') return null;
  if (path === '/') return 'service';
  if (path === '/health') return 'health';
  return null;
};

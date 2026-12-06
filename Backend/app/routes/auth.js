'use strict';

const prefix = '/api/auth/';
const methods = new Map([
  ['login', 'POST'],
  ['me', 'GET'],
  ['logout', 'POST']
]);

exports.match = path => {
  if (!path.startsWith(prefix)) return null;
  const action = path.slice(prefix.length);
  return {action, method: methods.get(action)};
};

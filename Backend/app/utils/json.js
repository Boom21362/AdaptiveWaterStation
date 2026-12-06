'use strict';

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isJson = req => (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() === 'application/json';

function json(res, status, body) {
  res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
  res.end(JSON.stringify(body));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let chunks = [], size = 0, failed = false;
    const fail = (status, message) => {
      if (failed) return;
      failed = true; chunks = []; clearTimeout(timer);
      reject(Object.assign(new Error(message), {status}));
    };
    const timer = setTimeout(() => fail(408, 'request_timeout'), 10000);
    req.on('data', chunk => {
      size += chunk.length;
      if (size > 16384) fail(413, 'payload_too_large');
      if (!failed) chunks.push(chunk);
    });
    req.on('end', () => {
      clearTimeout(timer);
      if (failed) return;
      try {resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));}
      catch {reject(Object.assign(new Error('invalid_json'), {status: 400}));}
    });
    req.on('error', () => fail(400, 'request_error'));
    req.on('aborted', () => fail(400, 'request_aborted'));
  });
}

module.exports = {isJson, isObject, json, readBody};

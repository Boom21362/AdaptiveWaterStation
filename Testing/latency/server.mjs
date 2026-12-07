import http from 'node:http';

const samples = [];
const timed = new Set(['ok', 'error']);
const untimed = new Set(['timeout', 'superseded', 'upload_unconfirmed']);

function valid(sample) {
  if (!sample || typeof sample.frame_id !== 'string' || !/^[a-f0-9]{24}$/.test(sample.frame_id)) return false;
  const ms = sample.capture_to_verdict_ms;
  return timed.has(sample.status)
    ? Number.isInteger(ms) && ms >= 0 && ms <= 0xffffffff
    : untimed.has(sample.status) && ms === null;
}

http.createServer(async (req, res) => {
  function reply(status, value) {
    res.writeHead(status, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
    res.end(JSON.stringify(value));
  }
  if (req.url !== '/samples') return reply(404, {error: 'Use /samples'});
  if (req.method === 'GET') return reply(200, samples);
  if (req.method !== 'POST') return reply(405, {error: 'Use GET or POST'});
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 1024) return reply(413, {error: 'Sample exceeds 1 KiB'});
      chunks.push(chunk);
    }
    const sample = JSON.parse(Buffer.concat(chunks).toString());
    if (!valid(sample)) return reply(400, {error: 'Invalid frame_id, status or capture_to_verdict_ms'});
    const {frame_id, status, capture_to_verdict_ms} = sample;
    samples.push({frame_id, status, capture_to_verdict_ms});
    if (samples.length > 1000) samples.shift();
    reply(201, {stored: true});
  } catch {
    reply(400, {error: 'Expected a JSON sample'});
  }
}).listen(Number(process.env.PORT || 3000), '0.0.0.0', function () {
  console.log('Latency samples at http://localhost:' + this.address().port + '/samples');
});

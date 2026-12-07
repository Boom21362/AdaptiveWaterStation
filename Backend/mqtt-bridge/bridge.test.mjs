import assert from 'node:assert/strict';
import {envelope,forward} from './forward.mjs';
const original={v:1,node_id:'test-node-01',boot_id:'console-test-01',seq:1,readings:{demo_value:42},test_data:true};
const data=Buffer.from(JSON.stringify(original));
const bridgeKey='B'.repeat(43);
assert.deepEqual(envelope(data),{schema_version:1,device_id:'test-node-01',measured_at:null,raw_payload:original});
assert.throws(()=>envelope(Buffer.from('{"message":"Hello from AWS IoT console"}')));
assert.throws(()=>envelope(Buffer.from('x'.repeat(12001))));
let posts=0;const seen=new Set();
const fetchImpl=async(url,options)=>{
  assert.equal(options.headers.Authorization,`Bearer ${bridgeKey}`);
  assert.equal(options.redirect,'error');
  assert.equal(options.method,'POST');
  posts++;assert.deepEqual(JSON.parse(options.body).raw_payload,original);
  const sample={sample_id:'16',device_id:original.node_id,received_at:'2026-11-20T00:00:00Z'};
  return new Response(JSON.stringify({stored:true,sample}),{status:201});
};
await assert.rejects(()=>forward(data,{fetchImpl,seen}),/BRIDGE_API_KEY/);
assert.equal((await forward(data,{fetchImpl,seen,bridgeKey})).sample_id,'16');
assert.equal((await forward(data,{fetchImpl,seen,bridgeKey})).skipped,true);assert.equal(posts,1);
const retrySeen = new Set();
let attempts = 0;
const retryOptions = {
  seen: retrySeen,
  bridgeKey,
  maxAttempts: 2,
  retryDelayMs: 0,
  fetchImpl: async () => {
    attempts++;
    if (attempts === 1) throw new Error('ambiguous timeout');

    return new Response(JSON.stringify({
      stored: true,
      duplicate: true,
      sample: {sample_id: '16', device_id: original.node_id},
    }), {status: 200});
  },
};

const retried = await forward(data, retryOptions);
assert.equal(retried.stored, true);
assert.equal(retried.duplicate, true);
assert.equal((await forward(data, retryOptions)).skipped, true);
assert.equal(attempts, 2);

const withoutIdentity = Buffer.from(JSON.stringify({...original, boot_id: undefined}));
let unkeyedAttempts = 0;
await assert.rejects(() => forward(withoutIdentity, {
  bridgeKey,
  retryDelayMs: 0,
  fetchImpl: async () => {
    unkeyedAttempts++;
    throw new Error('ambiguous timeout');
  },
}), /timeout/);
assert.equal(unkeyedAttempts, 1);

console.log('PASS mapping, POST confirmation, session duplicate suppression, keyed retry, and no retry without identity.');
console.log('All requests simulated locally. No MQTT connection or cloud writes.');

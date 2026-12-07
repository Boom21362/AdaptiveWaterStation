const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
export function envelope(bytes){
  if(Buffer.byteLength(bytes)>12000)throw new Error('MQTT message exceeds demo limit');
  const message=JSON.parse(bytes.toString());
  if(!object(message)||message.v!==1||typeof message.node_id!=='string'||!message.node_id||message.node_id.length>128||!object(message.readings))throw new Error('Not a supported firmware v1 message');
  const measured=message.measured_at??null;
  if(measured!==null&&(typeof measured!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/.test(measured)||!Number.isFinite(Date.parse(measured))))throw new Error('Invalid measured_at');
  return {schema_version:1,device_id:message.node_id,measured_at:measured,raw_payload:message};
}
export function identity(message){
  if(typeof message.boot_id!=='string'||!message.boot_id||!Number.isSafeInteger(message.seq)||message.seq<0)return null;
  return JSON.stringify([message.node_id,message.boot_id,message.seq]);
}
export async function forward(bytes, {
  apiBase = 'https://api.embed-project.thiraphatpp.com',
  bridgeKey,
  fetchImpl = fetch,
  seen = new Set(),
  maxAttempts = 3,
  retryDelayMs = 500,
} = {}) {
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(bridgeKey || '')) {
    throw new Error('Configure BRIDGE_API_KEY before forwarding');
  }
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 3) {
    throw new Error('maxAttempts must be 1..3');
  }

  const body = envelope(bytes);
  const key = identity(body.raw_payload);
  if (key && seen.has(key)) {
    return {skipped: true, reason: 'already_seen_in_this_process'};
  }

  const url = new URL(apiBase);
  if (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' &&
        ['localhost', '127.0.0.1'].includes(url.hostname))) {
    throw new Error('HTTPS required for remote API');
  }
  if (url.pathname !== '/' || url.search || url.hash ||
      url.username || url.password) {
    throw new Error('api_base must be an origin');
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await fetchImpl(url.origin + '/api/telemetry', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${bridgeKey}`,
        },
        redirect: 'error',
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(15000),
      });

      if (![200, 201].includes(response.status)) {
        throw Object.assign(
          new Error(`API HTTP ${response.status}`),
          {status: response.status}
        );
      }

      const result = await response.json();
      if (result.stored !== true || !result.sample?.sample_id ||
          result.sample.device_id !== body.device_id) {
        throw new Error('Storage not confirmed');
      }

      // Cache only after the API confirms storage.
      if (key) {
        seen.add(key);
        if (seen.size > 2000) seen.delete(seen.values().next().value);
      }

      return {
        stored: true,
        duplicate: result.duplicate === true,
        sample_id: String(result.sample.sample_id),
        device_id: result.sample.device_id,
        received_at: result.sample.received_at,
      };
    } catch (error) {
      const transient = !error.status ||
        error.status === 429 || error.status >= 500;

      // Replay only messages with an identity protected by DB uniqueness.
      if (!key || !transient || attempt === maxAttempts) throw error;
      await new Promise(resolve =>
        setTimeout(resolve, retryDelayMs * 2 ** (attempt - 1))
      );
    }
  }
}
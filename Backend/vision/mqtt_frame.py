"""Publish one JPEG and wait for its matching MQTT verdict using the AWS login on this host."""
import argparse
from concurrent.futures import Future
import hashlib
import json
from pathlib import Path
from uuid import uuid4

import boto3
from awscrt import auth, io, mqtt


def send(jpeg, region, test=False):
    if len(jpeg) > 128 * 1024 or not jpeg.startswith(b'\xff\xd8'):
        raise ValueError('Expected a JPEG of at most 128 KiB')
    session = boto3.Session(region_name=region)
    endpoint = session.client('iot').describe_endpoint(endpointType='iot:Data-ATS')['endpointAddress']
    cred = session.get_credentials().get_frozen_credentials()
    provider = auth.AwsCredentialsProvider.new_static(cred.access_key, cred.secret_key, cred.token)
    def sign(transform_args, **kwargs):
        config = auth.AwsSigningConfig(algorithm=auth.AwsSigningAlgorithm.V4,
                                       signature_type=auth.AwsSignatureType.HTTP_REQUEST_QUERY_PARAMS,
                                       region=region, service='iotdevicegateway', credentials_provider=provider,
                                       omit_session_token=True)
        signed = auth.aws_sign_request(transform_args.http_request, config)
        signed.add_done_callback(lambda f: transform_args.set_done(f.exception()))
    client = mqtt.Client(io.ClientBootstrap.get_or_create_static_default(), io.ClientTlsContext(io.TlsContextOptions()))
    frame = ('test-' if test else '') + uuid4().hex
    conn = mqtt.Connection(client=client, host_name=endpoint, port=443, client_id='vision-tool-'+uuid4().hex,
                           clean_session=True, use_websockets=True, websocket_handshake_transform=sign)
    result = Future()
    def on_reply(topic, payload, **kwargs):
        record = json.loads(payload)
        if record.get('frame_id') == frame and not result.done():
            result.set_result(record)
    conn.connect().result(timeout=20)
    try:
        sub, _ = conn.subscribe('water/AWS01/verdict', mqtt.QoS.AT_LEAST_ONCE, on_reply)
        sub.result(timeout=10)
        sent, _ = conn.publish('water/AWS01/frames/'+frame, jpeg, mqtt.QoS.AT_LEAST_ONCE)
        sent.result(timeout=15)
        record = result.result(timeout=120)
        if record['sha256'] != hashlib.sha256(jpeg).hexdigest():
            raise ValueError('Verdict refers to different JPEG bytes')
        return record
    finally:
        conn.disconnect().result(timeout=10)


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('--jpeg', type=Path, required=True)
    p.add_argument('--region', default='ap-southeast-2')
    p.add_argument('--test', action='store_true', help='Exercise MQTT and record the result without replacing the public feed')
    args = p.parse_args()
    record = send(args.jpeg.read_bytes(), args.region, args.test)
    print(json.dumps(record, indent=2))
    raise SystemExit(0 if record['status'] == 'ok' else 1)

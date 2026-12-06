"""One worker consumes the AWS IoT binary-image rule, runs WaterNet and returns a verdict."""
import base64
import hashlib
import io
import json
import logging
import os
import re
import time

import boto3
from PIL import Image

REGION = os.getenv('AWS_REGION', 'ap-southeast-2')
QUEUE = os.environ['VISION_QUEUE']
BUCKET = os.environ['VISION_BUCKET']
ENDPOINT = os.environ['VISION_ENDPOINT']
OUT_TOPIC = 'water/AWS01/verdict'
s3 = boto3.client('s3', region_name=REGION)
sqs = boto3.client('sqs', region_name=REGION)
runtime = boto3.client('sagemaker-runtime', region_name=REGION)
iot = boto3.client('iot-data', region_name=REGION, endpoint_url='https://' + os.environ['VISION_IOT_HOST'])


def latest_ms(key):
    # The two public keys are seeded at installation before starting the single worker.
    return int(s3.head_object(Bucket=BUCKET, Key=key)['Metadata'].get('received-ms', '0'))


def handle(event, attempt=1):
    frame = event['frame_id']
    if not re.fullmatch(r'[a-zA-Z0-9_-]{1,64}', frame):
        raise ValueError('invalid frame id')
    test = frame.startswith('test-')
    ms = int(event['received_ms'])
    jpeg = base64.b64decode(event['jpeg'], validate=True)
    if len(jpeg) > 128 * 1024:
        raise ValueError('oversize JPEG')
    digest = hashlib.sha256(jpeg).hexdigest()
    key = 'results/AWS01/' + frame + '.json'
    meta = {'frame-id': frame, 'received-ms': str(ms)}
    # Listing an exact prefix distinguishes a new record from a permissions failure.
    saved = s3.list_objects_v2(Bucket=BUCKET, Prefix=key, MaxKeys=1).get('Contents', [])
    if saved and saved[0]['Key'] == key:
        with s3.get_object(Bucket=BUCKET, Key=key)['Body'] as body:
            record = json.load(body)
        if digest != record['sha256']:
            raise ValueError('frame id was already used for different bytes')
        ms = record['received_ms']
        meta['received-ms'] = str(ms)
    else:
        record = dict(frame_id=frame, received_ms=ms, sha256=digest, endpoint=ENDPOINT,
                      source='deployment-test' if test else 'AWS01')
        try:
            with Image.open(io.BytesIO(jpeg)) as image:
                if image.format != 'JPEG' or image.width * image.height > 4_000_000:
                    raise ValueError('invalid JPEG')
                image.load()
        except (OSError, ValueError, Image.DecompressionBombError):
            record.update(status='error', error='invalid_jpeg')
        else:
            if not test and ms >= latest_ms('live.jpg'):
                s3.put_object(Bucket=BUCKET, Key='live.jpg', ContentType='image/jpeg', Body=jpeg,
                              CacheControl='no-store', Metadata=meta)
            try:
                reply = runtime.invoke_endpoint(EndpointName=ENDPOINT, ContentType='image/jpeg',
                                                Accept='application/json', Body=jpeg)
                with reply['Body'] as body:
                    prediction = json.load(body)
                record.update(status='ok', prediction=prediction)
            except Exception:
                if attempt < 4:
                    raise
                logging.exception('Inference retries exhausted for %s', frame)
                record.update(status='error', error='inference_unavailable')
        s3.put_object(Bucket=BUCKET, Key=key, ContentType='application/json', Body=json.dumps(record).encode())
    payload = json.dumps(record, separators=(',', ':'), allow_nan=False).encode()
    newest = not test and ms >= latest_ms('verdict')
    if newest:
        s3.put_object(Bucket=BUCKET, Key='verdict', Body=payload, ContentType='application/json',
                      CacheControl='no-store', Metadata=meta)
    iot.publish(topic=OUT_TOPIC, qos=1, retain=newest, payload=payload)
    logging.info('Processed %s (%s)', frame, record['status'])


def main():
    logging.basicConfig(level=logging.INFO)
    while True:
        try:
            batch = sqs.receive_message(QueueUrl=QUEUE, WaitTimeSeconds=20, MaxNumberOfMessages=1,
                                        AttributeNames=['ApproximateReceiveCount'])
            for message in batch.get('Messages', []):
                handle(json.loads(message['Body']), int(message['Attributes']['ApproximateReceiveCount']))
                sqs.delete_message(QueueUrl=QUEUE, ReceiptHandle=message['ReceiptHandle'])
        except Exception:
            logging.exception('Frame processing failed; SQS will retry')
            time.sleep(2)


if __name__ == '__main__':
    main()

"""Install the MQTT frame router and persistent worker on the project's SSM-managed vision host."""
import argparse
import json
import shlex
import subprocess
import time
from pathlib import Path

import boto3
from botocore.exceptions import ClientError

ROOT = Path(__file__).resolve().parent
p = argparse.ArgumentParser()
p.add_argument('--endpoint', help='Name when also provisioning the endpoint')
p.add_argument('--region', default='ap-southeast-2')
p.add_argument('--host-name', default='stripe-lab')
args = p.parse_args()
session = boto3.Session(region_name=args.region)
cf, iot, s3 = (session.client(n) for n in ('cloudformation', 'iot', 's3'))


def outputs(name):
    return {o['OutputKey']: o['OutputValue'] for o in cf.describe_stacks(StackName=name)['Stacks'][0]['Outputs']}


bucket = outputs('station-vision-storage')['Bucket']
endpoint = args.endpoint or outputs('station-vision-endpoint')['EndpointName']
hosts = session.client('ec2').describe_instances(Filters=[
    {'Name': 'tag:Name', 'Values': [args.host_name]}, {'Name': 'instance-state-name', 'Values': ['running']}])
instances = [i for r in hosts['Reservations'] for i in r['Instances']]
if len(instances) != 1:
    raise ValueError('Expected one running vision worker host')
host = instances[0]
profile = host['IamInstanceProfile']['Arn'].split('/')[-1]
role, = session.client('iam').get_instance_profile(InstanceProfileName=profile)['InstanceProfile']['Roles']
cert, = iot.list_thing_principals(thingName='AWS01')['principals']
stack = 'station-vision-mqtt'
subprocess.run(['aws', '--region', args.region, 'cloudformation', 'deploy', '--stack-name', stack,
                '--template-file', str(ROOT/'mqtt.yaml'), '--capabilities', 'CAPABILITY_IAM',
                '--no-fail-on-empty-changeset', '--parameter-overrides', f'Bucket={bucket}',
                f'Endpoint={endpoint}', 'WorkerRole='+role['RoleName'], 'DeviceCertificate='+cert], check=True)
queue = outputs(stack)['Queue']
broker = iot.describe_endpoint(endpointType='iot:Data-ATS')['endpointAddress']
try:
    s3.put_object(Bucket=bucket, Key='verdict', IfNoneMatch='*', ContentType='application/json',
                  CacheControl='no-store', Body=b'{"status":"waiting_for_frame"}')
except ClientError as e:
    if e.response['ResponseMetadata']['HTTPStatusCode'] != 412:
        raise
s3.upload_file(str(ROOT/'mqtt_worker.py'), bucket, 'deploy/vision-worker.py')
commands = f"""set -eu
install -d /opt/station-vision
cd /opt/station-vision
command -v pip3 >/dev/null || dnf install -y python3-pip
python3 -m venv .venv
.venv/bin/pip install --disable-pip-version-check 'boto3>=1.35,<2' 'Pillow>=10,<12'
aws --region {shlex.quote(args.region)} s3 cp s3://{bucket}/deploy/vision-worker.py worker.next
.venv/bin/python -m py_compile worker.next
mv worker.next worker.py
cat >/etc/systemd/system/station-vision.service <<'UNIT'
[Unit]
Description=Water station MQTT frame processing
After=network-online.target
Wants=network-online.target
[Service]
DynamicUser=yes
WorkingDirectory=/opt/station-vision
Environment=AWS_REGION={args.region}
Environment=VISION_IOT_HOST={broker}
Environment=VISION_BUCKET={bucket}
Environment=VISION_ENDPOINT={endpoint}
Environment=VISION_QUEUE={queue}
ExecStart=/opt/station-vision/.venv/bin/python -u /opt/station-vision/worker.py
Restart=always
RestartSec=3
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable station-vision
systemctl restart station-vision
sleep 2
systemctl is-active station-vision
"""
ssm = session.client('ssm')
cmd = ssm.send_command(InstanceIds=[host['InstanceId']], DocumentName='AWS-RunShellScript',
                       Parameters={'commands': [commands]})['Command']['CommandId']
for _ in range(180):
    time.sleep(3)
    response = ssm.get_command_invocation(CommandId=cmd, InstanceId=host['InstanceId'])
    if response['Status'] in ('Pending', 'InProgress', 'Delayed'):
        continue
    if response['Status'] != 'Success':
        raise RuntimeError(response['StandardErrorContent'] + response['StandardOutputContent'][-1200:])
    print(json.dumps({'broker': broker, 'queue': queue, 'endpoint': endpoint, 'service': 'active'}))
    break
else:
    raise TimeoutError(cmd)

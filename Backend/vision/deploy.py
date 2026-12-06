"""Deploy or update a single always-on CPU endpoint and the public latest-JPEG URL."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parent


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--region', default='ap-southeast-2')
    p.add_argument('--instance', default='ml.m5.large')
    p.add_argument('--roi', default='0,0,1,1')
    p.add_argument('--archive', type=Path, default=ROOT / 'model.tar.gz')
    args = p.parse_args()
    x0, y0, x1, y1 = map(float, args.roi.split(','))
    if not (0 <= x0 < x1 <= 1 and 0 <= y0 < y1 <= 1):
        p.error('ROI must be normalized left,top,right,bottom')
    model_digest = hashlib.sha256(args.archive.read_bytes()).hexdigest()
    sources = ('Dockerfile', 'inference.py')
    image_digest = hashlib.sha256(b''.join((ROOT / f).read_bytes() for f in sources)).hexdigest()[:24]
    aws = ['aws', '--no-cli-pager', '--region', args.region]

    def query(*cmd):
        return json.loads(subprocess.check_output([*aws, *cmd, '--output', 'json']))

    def deploy(name, template, *params):
        cmd = [*aws, 'cloudformation', 'deploy', '--stack-name', name,
               '--template-file', str(ROOT/template), '--no-fail-on-empty-changeset']
        if params:
            cmd += ['--capabilities', 'CAPABILITY_IAM', '--parameter-overrides', *params]
        subprocess.run(cmd, check=True)
        info = query('cloudformation', 'describe-stacks', '--stack-name', name)['Stacks'][0]
        return {o['OutputKey']: o['OutputValue'] for o in info['Outputs']}

    identity = query('sts', 'get-caller-identity')
    local_tag = 'station-waternet:' + image_digest
    storage = deploy('station-vision-storage', 'storage.yaml')
    bucket, repo = storage['Bucket'], storage['Repository']
    registry, repo_name = repo.split('/', 1)
    img = f'{repo}:{image_digest}'
    tags = query('ecr', 'list-images', '--repository-name', repo_name)['imageIds']
    if not any(tag.get('imageTag') == image_digest for tag in tags):
        subprocess.run(['docker', 'build', '--platform', 'linux/amd64', '--provenance=false', '-t', local_tag, str(ROOT)], check=True)
        password = subprocess.check_output([*aws, 'ecr', 'get-login-password'])
        subprocess.run(['docker', 'login', '--username', 'AWS', '--password-stdin', registry], input=password, check=True)
        subprocess.run(['docker', 'tag', local_tag, img], check=True)
        subprocess.run(['docker', 'push', img], check=True)
    key = f'models/{model_digest}.tar.gz'
    subprocess.run([*aws, 's3', 'cp', str(args.archive), f's3://{bucket}/{key}', '--only-show-errors'], check=True)
    ep = deploy('station-vision-endpoint', 'endpoint.yaml', f'Bucket={bucket}', f'ModelKey={key}',
                f'Image={img}', f'InstanceType={args.instance}', f'Roi={args.roi}',
                f"RepoArn=arn:aws:ecr:{args.region}:{identity['Account']}:repository/{repo_name}")
    print(json.dumps({**storage, **ep}, indent=2))


if __name__ == '__main__':
    main()

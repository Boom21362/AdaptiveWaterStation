"""Build the water-only image in-region when a local push cannot finish."""
import hashlib
import io
import json
from pathlib import Path
import time
import zipfile

import boto3

root = Path(__file__).resolve().parent
s = boto3.Session(region_name='ap-southeast-2')
cf, iam, cb, s3 = (s.client(n) for n in ('cloudformation','iam','codebuild','s3'))
out = {o['OutputKey']:o['OutputValue'] for o in cf.describe_stacks(StackName='station-vision-storage')['Stacks'][0]['Outputs']}
bucket, repo = out['Bucket'], out['Repository']
tag = hashlib.sha256(b''.join((root / f).read_bytes() for f in ('Dockerfile','inference.py'))).hexdigest()[:24]
registry, repo_name = repo.split('/', 1)
account = s.client('sts').get_caller_identity()['Account']
name = 'station-vision-build-'+str(int(time.time()))
key = 'deploy/'+name+'.zip'
src = io.BytesIO()
with zipfile.ZipFile(src, 'w') as z:
    for f in ('Dockerfile','inference.py','.dockerignore'):
        z.write(root/f, f)
    z.writestr('buildspec.yml', f"""version: 0.2
phases:
  build:
    commands:
      - aws ecr get-login-password | docker login --username AWS --password-stdin {registry}
      - docker build --platform linux/amd64 -t {repo}:{tag} .
      - docker push {repo}:{tag}
""")
s3.put_object(Bucket=bucket, Key=key, Body=src.getvalue())
role = iam.create_role(RoleName=name,AssumeRolePolicyDocument=json.dumps({'Version':'2012-10-17','Statement':[{'Effect':'Allow','Principal':{'Service':'codebuild.amazonaws.com'},'Action':'sts:AssumeRole'}]}))['Role']['Arn']
created=False
try:
    statements = [
        (['s3:GetObject','s3:GetObjectVersion'],f'arn:aws:s3:::{bucket}/{key}'),
        (['s3:GetBucketLocation','s3:GetBucketAcl'],f'arn:aws:s3:::{bucket}'),
        (['ecr:GetAuthorizationToken'],'*'),
        (['ecr:BatchCheckLayerAvailability','ecr:InitiateLayerUpload','ecr:UploadLayerPart','ecr:CompleteLayerUpload','ecr:PutImage'],f'arn:aws:ecr:{s.region_name}:{account}:repository/{repo_name}'),
        (['logs:CreateLogStream','logs:CreateLogGroup','logs:PutLogEvents'],f'arn:aws:logs:{s.region_name}:{account}:log-group:/aws/codebuild/{name}*')]
    iam.put_role_policy(RoleName=name,PolicyName='build',PolicyDocument=json.dumps({'Version':'2012-10-17','Statement':[{'Effect':'Allow','Action':a,'Resource':r} for a,r in statements]}))
    for i in range(8):
        try:
            cb.create_project(name=name,serviceRole=role,source={'type':'S3','location':bucket+'/'+key},artifacts={'type':'NO_ARTIFACTS'},environment={'type':'LINUX_CONTAINER','image':'aws/codebuild/standard:7.0','computeType':'BUILD_GENERAL1_SMALL','privilegedMode':True},timeoutInMinutes=25)
            created=True
            break
        except cb.exceptions.InvalidInputException:
            if i==7: raise
            time.sleep(5)
    build=cb.start_build(projectName=name)['build']['id']
    print(build,flush=True)
    while True:
        b=cb.batch_get_builds(ids=[build])['builds'][0]
        if b['buildStatus']!='IN_PROGRESS':break
        time.sleep(10)
    print(b['buildStatus'], b.get('logs',{}).get('deepLink'),flush=True)
    if b['buildStatus']!='SUCCEEDED':
        print(b['phases'])
        raise RuntimeError(b['buildStatus'])
finally:
    if created: cb.delete_project(name=name)
    iam.delete_role_policy(RoleName=name,PolicyName='build')
    iam.delete_role(RoleName=name)
    s3.delete_object(Bucket=bucket,Key=key)

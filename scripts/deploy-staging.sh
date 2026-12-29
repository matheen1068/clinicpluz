#!/usr/bin/env bash
# Deploys the workflow backend, then the clinic app, to ClinicPluz staging. Run from AWS CloudShell.
# Stops before changing anything if the stack is missing, tests fail, or a resource would be removed or replaced.
#   bash scripts/deploy-staging.sh          deploy
#   bash scripts/deploy-staging.sh --check  build, test and show the planned changes only
set -Eeuo pipefail
REGION=ap-south-1
STACK=clinicpluz-staging-workflow
HOST=dpq5w4kpcyvb4.cloudfront.net
BUCKET=${CLINIC_BUCKET:-clinicpluz-staging-web-01}
DIST=${CLINIC_DISTRIBUTION:-EP5S5732SHE3S}
CHECK_ONLY=${1:-}
# CloudShell sets AWS_REGION itself and it beats AWS_DEFAULT_REGION, so set both and also name it per command.
export AWS_REGION=$REGION AWS_DEFAULT_REGION=$REGION AWS_PAGER="" PATH="$HOME/.local/bin:$PATH"
# CloudShell keeps only 1 GB in the home folder, so downloads go to temporary space.
export npm_config_cache=/tmp/npm-cache
ROOT=$(cd "$(dirname "$0")/.." && pwd)
STEP=start
trap 'echo; echo "FAILED at: $STEP. Copy the lines above into the chat."' ERR
stop() { trap - ERR; echo; echo "STOPPED, nothing applied: $1"; exit 1; }
cf() { aws cloudformation "$@" --region "$REGION"; }
# CodePipeline hands over the files without git history, only the commit id.
version() { git -C "$ROOT" log --oneline -1 2>/dev/null || echo "${CODEBUILD_RESOLVED_SOURCE_VERSION:-unknown version}"; }
step() { STEP=$1; echo; echo "== $1"; }

step "Check AWS and tools"
version
STATE=$(cf describe-stacks --stack-name $STACK --query "Stacks[0].StackStatus" --output text) || stop "stack $STACK not found in $REGION"
case "$STATE" in *_COMPLETE) ;; *) stop "stack is busy or broken ($STATE)";; esac
aws s3api head-bucket --bucket "$BUCKET" >/dev/null || stop "cannot reach bucket $BUCKET"
command -v esbuild >/dev/null && command -v pnpm >/dev/null || npm i -g esbuild@0.25.12 pnpm@10.28.0 --prefix ~/.local

step "Build and test the clinic app"
cd "$ROOT/apps/clinic"
pnpm install --frozen-lockfile --store-dir /tmp/pnpm-store || true
npm test >/tmp/clinic-test.log 2>&1 || { tail -30 /tmp/clinic-test.log; stop "clinic app tests failed"; }
rm -rf dist
VITE_DEMO_HOSTNAME=$HOST npm run build
grep -q "$HOST" dist/assets/*.js || stop "the app was built without its web address"

step "Build and plan the backend"
cd "$ROOT/services/clinic-workflow-aws"
sam build
sam package --region $REGION --resolve-s3 --output-template-file /tmp/packaged-workflow.yaml >/dev/null
CHANGE=release-$(date +%Y%m%d%H%M%S)
PARAMS=$(cf describe-stacks --stack-name $STACK --query "Stacks[0].Parameters[].ParameterKey" --output text | tr '\t' '\n' | awk 'NF{printf "ParameterKey=%s,UsePreviousValue=true ",$1}')
# shellcheck disable=SC2086
cf create-change-set --stack-name $STACK --change-set-name "$CHANGE" --template-body file:///tmp/packaged-workflow.yaml \
  --capabilities CAPABILITY_IAM CAPABILITY_NAMED_IAM CAPABILITY_AUTO_EXPAND --parameters $PARAMS >/dev/null
cf wait change-set-create-complete --stack-name $STACK --change-set-name "$CHANGE" 2>/dev/null || true
show() { cf describe-change-set --stack-name $STACK --change-set-name "$CHANGE" --query "$1" --output text; }
STATUS=$(show Status); REASON=$(show StatusReason)
RISKY=$(show "Changes[?ResourceChange.Action=='Remove' || ResourceChange.Replacement=='True' || ResourceChange.Replacement=='Conditional'].ResourceChange.LogicalResourceId")
show "Changes[].ResourceChange.[Action,LogicalResourceId,Replacement]"
[ -z "$RISKY" ] || stop "these would be removed or replaced: $RISKY"
if [ -n "${PIPELINE:-}" ]; then
  # The pipeline has no permission on tables, buckets, logins or secrets, so say so now instead of failing halfway.
  PROTECTED=$(show "Changes[?contains(['AWS::DynamoDB::Table','AWS::S3::Bucket','AWS::S3::BucketPolicy','AWS::Cognito::UserPool','AWS::Cognito::UserPoolClient','AWS::Cognito::UserPoolDomain','AWS::Cognito::ManagedLoginBranding','AWS::SecretsManager::Secret'], ResourceChange.ResourceType)].ResourceChange.LogicalResourceId")
  [ -z "$PROTECTED" ] || stop "this release changes data or login resources ($PROTECTED). Run this script from CloudShell instead."
fi
NOCHANGE=""
if [ "$STATUS" != CREATE_COMPLETE ]; then
  echo "$REASON" | grep -qiE "didn't contain changes|no updates" || stop "$STATUS: $REASON"
  NOCHANGE=1
fi
if [ "$CHECK_ONLY" = --check ]; then
  cf delete-change-set --stack-name $STACK --change-set-name "$CHANGE"
  echo; echo "CHECK PASSED, nothing applied"; exit 0
fi

step "Update the backend"
if [ -n "$NOCHANGE" ]; then echo "Backend already up to date"; else
  cf execute-change-set --stack-name $STACK --change-set-name "$CHANGE"
  cf wait stack-update-complete --stack-name $STACK
  echo "Backend updated"
fi

step "Upload the clinic app"
cd "$ROOT/apps/clinic"
aws s3 sync dist/assets "s3://$BUCKET/assets" --cache-control "public,max-age=31536000,immutable"
aws s3 cp dist/index.html "s3://$BUCKET/index.html" --cache-control "no-cache"
aws cloudfront create-invalidation --distribution-id "$DIST" --paths "/*" --query "Invalidation.Status" --output text
echo; echo "ALL DONE: $(version)"

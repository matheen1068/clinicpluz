#!/usr/bin/env bash
# Deploys the control panel (backend, then web app) to ClinicPluz staging. Run from AWS CloudShell.
# Stops before changing anything if a stack is missing, a test fails, or a resource would be removed or replaced.
#   bash control-panel/deploy.sh          deploy
#   bash control-panel/deploy.sh --check  build, test and show the planned changes only
set -Eeuo pipefail
REGION=ap-south-1
STACK=clinicpluz-staging-control-api
WEB_STACK=clinicpluz-staging-control-web
WORKFLOW_STACK=clinicpluz-staging-workflow
CLINIC_ORIGIN=${CLINIC_ORIGIN:-https://dpq5w4kpcyvb4.cloudfront.net}
CHECK_ONLY=${1:-}
# CloudShell sets AWS_REGION itself and it beats AWS_DEFAULT_REGION, so set both and also name it per command.
export AWS_REGION=$REGION AWS_DEFAULT_REGION=$REGION AWS_PAGER="" PATH="$HOME/.local/bin:$PATH"
# CloudShell keeps only 1 GB in the home folder, so downloads go to temporary space.
export npm_config_cache=/tmp/npm-cache
ROOT=$(cd "$(dirname "$0")" && pwd)
STEP=start
APPLIED=""
trap 'echo; echo "FAILED at: $STEP. Copy the lines above into the chat."' ERR
stop() { trap - ERR; echo; if [ -z "$APPLIED" ]; then echo "STOPPED, nothing applied: $1"; else echo "FAILED at: $STEP: $1"; fi; exit 1; }
cf() { aws cloudformation "$@" --region "$REGION"; }
# CodePipeline hands over the files without git history, only the commit id.
version() { git -C "$ROOT" log --oneline -1 2>/dev/null || echo "${CODEBUILD_RESOLVED_SOURCE_VERSION:-unknown version}"; }
step() { STEP=$1; echo; echo "== $1"; }
output() { cf describe-stacks --stack-name "$1" --query "Stacks[0].Outputs[?OutputKey=='$2'].OutputValue" --output text; }
need() { if [ -z "$2" ] || [ "$2" = None ]; then stop "could not find $1"; fi; }

step "Check AWS and tools"
version
for name in $STACK $WEB_STACK $WORKFLOW_STACK; do
  STATE=$(cf describe-stacks --stack-name "$name" --query "Stacks[0].StackStatus" --output text) || stop "stack $name not found in $REGION"
  case "$STATE" in *_COMPLETE) ;; *) stop "stack $name is busy or broken ($STATE)";; esac
done
BUCKET=$(output $WEB_STACK WebBucketName); need "the web bucket" "$BUCKET"
DIST=$(output $WEB_STACK DistributionId); need "the web distribution" "$DIST"
ORIGIN=$(output $WEB_STACK PublicOrigin); need "the web address" "$ORIGIN"
CLIENT_ID=$(output $STACK OperatorClientId); need "the operator login client" "$CLIENT_ID"
LOGIN=$(output $STACK OperatorHostedDomain); need "the operator login address" "$LOGIN"
CLINICAL=$(output $WORKFLOW_STACK ClinicalTableName); need "the clinical table" "$CLINICAL"
LOGOS=$(cf describe-stack-resource --stack-name $WORKFLOW_STACK --logical-resource-id ClinicLogoBucket --query "StackResourceDetail.PhysicalResourceId" --output text); need "the logo bucket" "$LOGOS"
aws s3api head-bucket --bucket "$BUCKET" >/dev/null || stop "cannot reach bucket $BUCKET"
command -v esbuild >/dev/null && command -v pnpm >/dev/null || npm i -g esbuild@0.25.12 pnpm@10.28.0 --prefix ~/.local

step "Build and test the web app"
cd "$ROOT/web"
pnpm install --frozen-lockfile --store-dir /tmp/pnpm-store || true
npm test >/tmp/control-test.log 2>&1 || { tail -30 /tmp/control-test.log; stop "web app tests failed"; }
rm -rf dist
VITE_OPERATOR_AUTH_DOMAIN=$LOGIN VITE_OPERATOR_CLIENT_ID=$CLIENT_ID VITE_OPERATOR_REDIRECT_URI=$ORIGIN/control/callback \
  VITE_OPERATOR_LOGOUT_URI=$ORIGIN/control/ VITE_CLINIC_APP_ORIGIN=$CLINIC_ORIGIN npm run build
for value in "$LOGIN" "$CLIENT_ID" "$ORIGIN" "$CLINIC_ORIGIN"; do
  grep -qF "$value" dist/assets/*.js || stop "the app was built without $value"
done

step "Build and plan the backend"
cd "$ROOT/api"
sam build
sam package --region $REGION --resolve-s3 --output-template-file /tmp/packaged-control.yaml >/dev/null
CHANGE=release-$(date +%Y%m%d%H%M%S)
PARAMS=$(cf describe-stacks --stack-name $STACK --query "Stacks[0].Parameters[].ParameterKey" --output text | tr '\t' '\n' |
  awk 'NF && $1!="ClinicalTableName" && $1!="ClinicLogoBucketName"{printf "ParameterKey=%s,UsePreviousValue=true ",$1}')
# shellcheck disable=SC2086
cf create-change-set --stack-name $STACK --change-set-name "$CHANGE" --template-body file:///tmp/packaged-control.yaml \
  --capabilities CAPABILITY_IAM CAPABILITY_NAMED_IAM CAPABILITY_AUTO_EXPAND --parameters $PARAMS \
  "ParameterKey=ClinicalTableName,ParameterValue=$CLINICAL" "ParameterKey=ClinicLogoBucketName,ParameterValue=$LOGOS" >/dev/null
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
APPLIED=1
if [ -n "$NOCHANGE" ]; then echo "Backend already up to date"; else
  cf execute-change-set --stack-name $STACK --change-set-name "$CHANGE"
  cf wait stack-update-complete --stack-name $STACK
  echo "Backend updated"
fi

step "Upload the web app"
cd "$ROOT/web"
aws s3 sync dist/assets "s3://$BUCKET/control/assets" --cache-control "public,max-age=31536000,immutable"
aws s3 cp dist/favicon.svg "s3://$BUCKET/control/favicon.svg" --cache-control "public,max-age=86400"
aws s3 cp dist/index.html "s3://$BUCKET/control/index.html" --cache-control "no-cache"
aws cloudfront create-invalidation --distribution-id "$DIST" --paths "/control/*" --query "Invalidation.Status" --output text
echo; echo "ALL DONE: $(version)"; echo "$ORIGIN/control/"

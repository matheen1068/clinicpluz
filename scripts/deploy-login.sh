#!/usr/bin/env bash
# Deploys the staff login service and its emails to ClinicPluz staging. Run from AWS CloudShell, never from the pipeline.
# Stops before changing anything if the stack is missing, tests fail, or a resource would be removed or replaced.
#   bash scripts/deploy-login.sh          deploy
#   bash scripts/deploy-login.sh --check  build, test and show the planned changes only
set -Eeuo pipefail
REGION=ap-south-1
STACK=clinicpluz-staging-auth
ORIGIN=https://dpq5w4kpcyvb4.cloudfront.net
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
command -v esbuild >/dev/null || npm i -g esbuild@0.25.12 --prefix ~/.local

step "Check the clinic app is new enough"
# The invite email links to /clinic/go/login/, so the app that understands it has to be live first.
PAGE=$(curl -fsS "$ORIGIN/clinic/go/login/") || stop "cannot open $ORIGIN"
ASSET=$(echo "$PAGE" | grep -oE '/assets/[^"]+\.js' | head -1)
[ -n "$ASSET" ] && curl -fsS "$ORIGIN$ASSET" | grep -c 'clinic\\/go\\/login' >/dev/null || stop "deploy the clinic app first (scripts/deploy-staging.sh or the pipeline), then run this again"

step "Test the login service"
cd "$ROOT/services/clinic-auth-aws"
npm test >/tmp/auth-test.log 2>&1 || { tail -30 /tmp/auth-test.log; stop "login service tests failed"; }

step "Build and plan the backend"
cd "$ROOT/services/clinic-auth-aws"
sam build
sam package --region $REGION --resolve-s3 --output-template-file /tmp/packaged-auth.yaml >/dev/null
CHANGE=release-$(date +%Y%m%d%H%M%S)
PARAMS=$(cf describe-stacks --stack-name $STACK --query "Stacks[0].Parameters[].ParameterKey" --output text | tr '\t' '\n' | awk 'NF{printf "ParameterKey=%s,UsePreviousValue=true ",$1}')
# shellcheck disable=SC2086
cf create-change-set --stack-name $STACK --change-set-name "$CHANGE" --template-body file:///tmp/packaged-auth.yaml \
  --capabilities CAPABILITY_IAM CAPABILITY_NAMED_IAM CAPABILITY_AUTO_EXPAND --parameters $PARAMS >/dev/null
cf wait change-set-create-complete --stack-name $STACK --change-set-name "$CHANGE" 2>/dev/null || true
show() { cf describe-change-set --stack-name $STACK --change-set-name "$CHANGE" --query "$1" --output text; }
STATUS=$(show Status); REASON=$(show StatusReason)
RISKY=$(show "Changes[?ResourceChange.Action=='Remove' || ResourceChange.Replacement=='True' || ResourceChange.Replacement=='Conditional'].ResourceChange.LogicalResourceId")
show "Changes[].ResourceChange.[Action,LogicalResourceId,Replacement]"
[ -z "$RISKY" ] || stop "these would be removed or replaced: $RISKY"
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

echo; echo "ALL DONE: $(version)"

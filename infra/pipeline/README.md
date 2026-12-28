# Staging pipeline

Push to `staging`, then CodePipeline runs: tests and planned changes, your approval, deploy (clinic app, then control panel).

1. Create: `aws cloudformation deploy --region ap-south-1 --stack-name clinicpluz-staging-pipeline --template-file infra/pipeline/template.yaml --capabilities CAPABILITY_IAM`
2. Authorise GitHub once: Developer Tools, Settings, Connections, `clinicpluz-github`, Update pending connection. Limit the GitHub app to this repository.
3. The first run fails because GitHub was not connected yet. Press **Release change**.

What it cannot do: change tables, buckets, login pools or secrets, read a patient record, or deploy the auth stack. A release that touches those stops at the check and says to use CloudShell. It can edit the permissions of the staging functions' own roles, which is why the approval matters: read the plan before approving.

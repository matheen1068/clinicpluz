# Control panel API

Every `/api/control/*` route needs an access token from the operator user pool (MFA required), checked by API Gateway, plus a place on the `AllowedOperatorSubs` list. Changes also need the exact `Origin`. Lists return a signed `nextCursor`. A stale `expectedVersion` returns `409 version_conflict`.

`src/core.ts` holds the routes and rules, `src/aws.ts` the DynamoDB and Cognito code, `src/deletion.ts` the permanent delete, `template.yaml` the stack.

| Route | Does |
| --- | --- |
| `GET overview` | All clinics with status, features, people counts and off-boarding; owners; deleted clinics |
| `GET people`, `GET activity`, `GET clinics/:slug/activity` | People and changes, in pages |
| `POST onboarding` | Creates owner (or uses one), clinic, features and first admin, then opens it. If only the invite fails, returns `201` with `inviteProblem` and leaves the clinic closed |
| `PATCH`, `POST {remove:true} customers/:id` | Rename an owner; remove one without clinics |
| `PATCH clinics/:slug/details`, `/state`, `PUT /modules`, `/profile-access` | Name, open or closed, features, who edits the profile |
| `GET clinics/:slug/logins` | Email and login state from Cognito |
| `POST`, `PATCH clinics/:slug/staff...` | Invite, change role or access; `/resend-invite`, `/email`, `/reset-password`, `/remove` |
| `POST clinics/:slug/offboarding`, `/cancel`, `/delete` | Close and start the 7-day wait; keep; delete after the wait with `confirmSlug` |

Older routes under `customers/:id/branches` and `branches/:slug` still work and are used to connect a clinic from before owners existed.

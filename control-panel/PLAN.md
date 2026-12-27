# Control panel redesign: the plan

One folder for the whole control panel: `web` (screens), `api` (backend), `hosting` (CloudFront and S3), `docs`, `deploy.sh`.

## What an operator can do

| Area | What it controls |
| --- | --- |
| Overview | Every clinic with its status, what needs attention, recent changes |
| Onboard | One form creates the clinic, turns on its features, emails the first admin, and opens it |
| Clinics | Rename, open, pause, features (front desk, doctor visits, billing, pharmacy), who may edit the clinic profile |
| People | Everyone across all clinics: invite, resend, correct the email, reset password, change role, turn access off or on, remove |
| Off-board | Pause and start a 7-day wait, cancel any time, then permanently delete by typing the clinic's web name |
| Owners | Rename an owner, remove one that has no clinics |
| Activity | Every change, who made it and when |

## Rules that do not bend

1. **Full control of clinics and users, no patient records.** The panel's API has no permission on the clinical table.
2. **Permanent deletion is a separate function with its own role.** It can list keys and delete them; it cannot read a patient record. It re-checks the 7 days itself.
3. **Nothing deletes itself.** After 7 days the delete button unlocks and a person has to press it.
4. A deleted clinic's web name is never reused, so an old link or login can never land in someone else's clinic.
5. An open clinic always keeps at least one active admin.
6. Only switches that the clinic app enforces are shown.
7. Every saved change is version-checked and written to the activity log in the same transaction. Email and password actions happen in Cognito first and are logged right after.

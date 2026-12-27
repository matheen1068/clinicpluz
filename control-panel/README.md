# ClinicPluz control panel

The ClinicPluz team's own app for running every clinic: onboarding, features, people, off-boarding and activity. Synthetic staging data only.

- `web/` screens (React). `api/` backend (Lambda, DynamoDB, Cognito) and the separate deletion function. `hosting/` CloudFront and S3. `docs/` earlier design notes. `PLAN.md` what it does and the rules it keeps.

## Deploy to staging

From CloudShell: `bash control-panel/deploy.sh`. Add `--check` to see the planned changes without applying them. It stops before touching anything if a test fails or AWS would remove or replace a resource.

## Test

- `cd api && npm install && npm test` for the rules, `npm run test:aws` for the real code against a local AWS simulator (`pip install 'moto[server]'`).
- `cd web && pnpm install && npm test && npm run build`.
- `cd api && npm run local` serves the built app against the simulator at `http://127.0.0.1:8791/control/`. The build needs the `VITE_` values in `web/.env.example`.

## Good to know

- The API cannot read or write the clinical table. Only the deletion function can delete from it, by key, and it cannot read what it deletes.
- Deleting is permanent in the app, but AWS point-in-time backups of both tables age out on their own schedule (up to 35 days).
- `pharmacy` is saved with the clinic's other modules. A clinic saved before the switch existed counts as having a pharmacy when billing and consultations are on. `lab_reports` and `email_notifications` are stored but nothing enforces them, so they are not shown.
- A person who is removed keeps a row with their username, so it is never given to someone else.
- To add a teammate, create them in the operator user pool and add their `sub` to `AllowedOperatorSubs`. Every operator has the same full access.

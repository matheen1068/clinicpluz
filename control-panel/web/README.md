# Control panel web app

React and Vite, served under `/control/`. Pages use the hash (`#/clinics/goodwell/people`), so hosting needs no extra routes.

Sign-in is Cognito managed login with PKCE. The access token stays in memory; after a refresh the app goes back through sign-in once, which is instant while the Cognito session is alive. Values starting `VITE_` are public settings, never secrets.

`src/model.ts` holds all wording and rules that can be tested without a browser. A door shows a clinic's state: lit is open, shut is closed, dashed needs setup, amber is leaving.

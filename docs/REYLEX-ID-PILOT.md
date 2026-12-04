# PULSE customer sign-in pilot

This adapter is dormant without a `REYLEX_ID` service binding and is only active
on the canonical PULSE hostname. It does not change password sign-in, a local
PULSE workspace role or password, standalone PULSE Admin, or the named
`CompanyHQ` provisioning entrypoint. No new migration is required.

After the separately deployed identity service is approved for activation,
configure this Worker with a same-account service binding:
```json
{"binding":"REYLEX_ID","service":"reylex-id","entrypoint":"PulseIdentity"}
```
No activation config is included with this change. Identity must consume each
code at most once and enforce code expiry, product binding, exact enrolled
tenant/account mapping, and suspended-account restrictions. New PULSE sessions
from this path expire after 30 minutes; an already issued session is not revoked
by changes in the identity service. Legacy local PULSE sessions are unchanged.

Run `node tests/reylex-id.mjs` with Node.js 24 to verify the adapter with a
disposable SQLite database and an in-memory identity fixture. Actual private
Cloudflare service binding transport should be tested on approved infrastructure
before activating the pilot.

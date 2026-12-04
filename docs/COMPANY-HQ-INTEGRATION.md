# Company HQ service binding

The named `CompanyHQ` export on the `pulse` Worker is separate from the
public Worker and uses the same provisioning code, D1 database, seat controls,
and audit trail as standalone PULSE Admin. No new public provisioning endpoint,
shared credential, or D1 migration is needed for this integration.

In the authenticated REYLEX HQ Worker, bind:

```json
{"binding":"PULSE_ADMIN","service":"pulse","entrypoint":"CompanyHQ"}
```

Deploy the PULSE Worker with this export before deploying its HQ caller. Use
`env.PULSE_ADMIN.fetch()` with origin `https://pulse.hq.internal`, the authenticated
owner’s email in a server-set `X-Reylex-Actor` header, and a JSON body when needed.
Never forward an actor header supplied by a browser. Only bind this entrypoint to
authorized Workers in the same Cloudflare account. Audit entries identify HQ
actions as `reylex-hq:<owner email>`. The allowed paths are `GET/POST /companies`,
`PATCH /companies/:id`, `GET/POST /companies/:id/users`,
`PATCH /companies/:id/users/:id`, and `GET /companies/:id/audit`.

Run `node tests/platform-admin-hq.mjs` for a disposable SQLite integration test.

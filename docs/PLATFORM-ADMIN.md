# PULSE platform administration

The separate administration console lives at **`/admin`** and never renders the normal maintenance workspace. The platform login is **Company ID `Pulse-Admin`**, **Username `jmyall`**. The one-time owner setup generates its password privately in the browser. PULSE stores only a salted verifier in D1, never the raw password. No Cloudflare Worker password secret is required.

A platform session cannot call the maintenance API. A company login, including a company administrator, cannot open the platform API. The sole exception is first-time setup, which an explicit database configuration limits to one existing active owner account in `pulse-demo`.

## What it manages

- Create a company and its first administrator together; both are saved or both roll back.
- Set a subscription plan label and seat limit, and see active, total and available seats. Only active company users consume seats. Adding or reactivating users requires available capacity, including from the existing in-company Add User screen.
- Create company users, change roles (administrator, manager, supervisor, technician, viewer), set initial passwords, reset them, and disable or reactivate users. Changes to roles, passwords and disabled status invalidate existing sessions. The last active company administrator cannot be disabled or demoted.
- View recent platform changes recorded against the selected company.

Seat management does not charge a card or call a billing provider. Existing company users and maintenance data are preserved. The first administrator signs into the regular PULSE homepage with the new company ID. The original public request-intake endpoint still routes to `pulse-demo`; it is not a per-company public request portal.

## Go-live checklist

1. **Back up the correct database.** Confirm the Worker binding `PULSE_DB` points to the intended `pulse-db` and record a D1 Time Travel bookmark. Inspect the live schema. This database previously had partially applied migrations.
2. **Apply only the new additive migration** [0011_platform_admin.sql](../migrations/0011_platform_admin.sql) before deploying this Worker. Do not run all migration files against the manually reconciled live D1 database. If 0011 is absent and a bookmark is available, use `npx wrangler d1 execute pulse-db --remote --file=migrations/0011_platform_admin.sql` from the repository root with the verified Worker binding, or apply it through the authorized D1 console. If partially applied, inspect before retrying the non-idempotent `ALTER TABLE`.
3. **Pin the existing owner explicitly in D1.** As the authorized database operator, locate the exact, verified existing active `pulse-demo` administrator account, read back its internal user ID, and run the following with that ID substituted. Do not choose an account based on a display name or an unverified email. Confirm one row was created and that its password verifier is still unset. The migration intentionally does not choose an owner.
   ```sql
   INSERT INTO platform_admin_config(id,owner_user_id)
   SELECT 1,id FROM users
   WHERE id='<verified owner user ID>' AND company_id='pulse-demo'
     AND role='admin' AND disabled_at IS NULL;
   ```
4. **Deploy and initialize privately.** In the same browser that is authenticated as that existing PULSE owner, open `/admin?setup=1`. Choose **Generate password** and save it in your password manager before choosing **Set password and sign in**. The generated value is not recoverable from PULSE afterward. Bootstrap is blocked for all other accounts and closes permanently after a password is set. For operator recovery, verify the owner and record a recovery point before intentionally clearing the verifier, salt and initialization timestamp in that one configuration row, invalidate platform sessions, and repeat private setup. Do not use a password written in chat.
5. **Verify before expanding access.** Confirm ordinary tenant login and the separate admin sign-in. Create a disposable company, check seat enforcement, and sign in as its new administrator. Put the platform console behind an additional identity gate such as Cloudflare Access before granting access beyond this demo, and complete a broader review of tenant isolation and access controls.

## Test without touching live D1

Run `node tests/platform-admin.mjs` and `node tests/qa-smoke.mjs` with Node 24. Both use a fresh in-memory database. The platform suite covers owner-bound bootstrap, salted verifiers, separate sessions, rollback, tested company isolation, seat caps, role/password/status changes, logout and throttling. These are targeted tests, not a comprehensive multi-tenant security certification. The legacy `functions/api` Cloudflare Pages code is not the Worker entry point for this console and must not share its database.

### Company-admin password resets

In the regular PULSE workspace, open **Settings → Administration → Company Users**.
A company administrator can reset an active non-admin account from that company.
Confirm your own password, then enter a new password or generate one. Save it
securely before submitting and share it through a secure channel. Existing
sessions are revoked, and the company audit log records the reset without the
password. Administrator accounts are managed separately in **PULSE Admin**.
No database migration is required for this feature.

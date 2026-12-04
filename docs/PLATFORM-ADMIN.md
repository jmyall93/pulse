# PULSE platform administration

The separate administration console lives at **`/admin`**. It never renders the company maintenance workspace. The platform credential is **Company ID `Pulse-Admin`**, **Username `jmyall`**; set the password as a private Worker secret. A platform session cannot call the maintenance API. A company login, including a company administrator, cannot open the platform API.

## What it manages

- Create a company and its first administrator together; both are saved or both roll back.
- Set a subscription plan label and seat limit, and see active, total and available seats. Only active company users consume seats. Adding or reactivating users requires available capacity, including from the existing in-company Add User screen.
- Create company users, change their roles (administrator, manager, supervisor, technician, viewer), set an initial password, reset it, and disable or reactivate users. Changes to roles, passwords and disabled status invalidate existing sessions. The last active company administrator cannot be disabled or demoted. Passwords are never shown again or written to platform logs.
- View recent platform changes recorded against the selected company.

Seat management does **not** change payment amounts, charge a card, start or cancel subscriptions, or call a billing provider. Existing company users and work data are preserved. The first admin signs into the normal PULSE homepage using the new company ID. The original public request-intake endpoint still explicitly routes to `pulse-demo`; it is not a per-company public request portal.

## Go-live checklist

1. **Back up the correct database.** Confirm the Worker binding `PULSE_DB` points to the intended `pulse-db` and record its D1 Time Travel bookmark. Compare the live schema with the migration; this demo previously had partially applied migrations. If 0011 is already partially applied, inspect before retrying rather than repeating the non-idempotent `ALTER TABLE`.
2. **Apply only the new additive migration** [0011_platform_admin.sql](../migrations/0011_platform_admin.sql), before deploying the new Worker. Do not run all files against this manually reconciled database. If using Wrangler against the confirmed binding, from the repository root run `npx wrangler d1 execute pulse-db --remote --file=migrations/0011_platform_admin.sql` only after confirming the migration is absent and the bookmark is available. This adds four tables and a nullable disabled-user field; it also registers existing company IDs with an initial seat limit of at least 25, so no existing users are deactivated.
3. **Set the credential privately.** In the `pulse` Worker’s production Settings → Variables and Secrets, set a **Secret** called `PULSE_ADMIN_PASSWORD`, or use the interactive `npx wrangler secret put PULSE_ADMIN_PASSWORD` prompt. Use a password-manager-generated value of 24+ random characters; never use a password posted in chat or commit it to the repository. The API stays unavailable until a password meeting its validation is configured. Rotating the secret invalidates existing platform sessions.
4. **Deploy, then smoke-test.** Check the normal login still works; open `/admin` on the Worker; sign in; create a disposable company and admin; check the seat counts; sign into the disposable company separately. On first production use outside this demo, put `/admin`, `/admin/`, and `/api/platform-admin/*` behind an additional identity gate such as Cloudflare Access and complete broader tenant-isolation/security review.

## Test without touching Cloudflare

Run `node tests/platform-admin.mjs` and `node tests/qa-smoke.mjs` using Node 24. Both apply migrations to an in-memory database. The platform suite covers the separate login, recovery from failed provisioning, company data isolation for tested workflows, seat caps, user role/password/status changes, logout and throttling. These are targeted tests, not a comprehensive multi-tenant security certification. The legacy `functions/api` Cloudflare Pages code is not the Worker entry point for this console and must not share its database.

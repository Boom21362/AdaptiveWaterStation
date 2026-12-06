# AdaptiveWaterStation admin access

The backend serves the admin dashboard at `/admin`. The database operator provisions an administrator account and assigns its stations. Administrators sign in with their email and password. The browser keeps its one-hour bearer token in memory. Refreshing or closing the page requires signing in again. Logout revokes that specific session in PostgreSQL. Other devices can have their own sessions.

An assignment grants access to a physical water station (`dispenser`) and the sensor nodes and gateways registered under it. A station can be assigned to several admins, and an admin can be assigned several stations. The API applies assignments to station lists, direct IDs, analytics, aggregate dashboard totals, tank and usage history, device lists, sample lists, and individual samples. An unassigned direct station or sample ID returns `404`. Assignments are managed by the database operator.

## API

| Method and path | Input and behavior |
| --- | --- |
| `POST /api/auth/login` | `{email, password}` returns an admin profile, a bearer token, and its lifetime in seconds. Unknown accounts, disabled accounts, and incorrect passwords return a generic `401`. |
| `GET /api/auth/me` | Returns the current admin profile with a valid admin token. |
| `POST /api/auth/logout` | Revokes the presented admin session. |
| `GET /api/stations`, `GET /api/dashboard`, `GET /api/devices`, `GET /api/telemetry` and their supported read routes | Require an admin token and are limited to assigned stations. Lists and totals filter out unassigned rows. `GET /api/telemetry` also accepts `station_id`. `GET /api/stations` accepts `after_id` with zero offset. |
| `PATCH /api/stations/:id` | Requires an admin token and assignment to the station. Accepts `name` and `location`. |
| `POST /api/telemetry`, `GET /api/telemetry/:sample_id` | The bridge bearer key permits ingest and individual-sample read-back. Admin bearer tokens can read individual samples under assigned stations. |

Passwords are hashed with salted scrypt and require at least 12 characters and at most 256 UTF-8 bytes when provisioned. JWT signature, issuer, audience, expiry, and the corresponding token hash in PostgreSQL are checked for admin requests. The API limits repeated sign-in requests per process by source and normalized email. The API returns success before attempting the sign-in notification. An SMTP failure leaves the authenticated session active.

## Prepare the server

1. Confirm the live backend version, the dashboard origin, the bridge service and its current API base, and the PostgreSQL database before replacing any files. Save the currently installed backend and bridge directories and their systemd units so they can be restored together. Legacy HTTP writers that use `POST /api/telemetry` also need the service credential or must move to the authenticated MQTT path.
2. Check that the database is `embedded` and the three admin tables are absent from `public`, then apply `database/003-admin-auth.sql` under the `public` search path with `psql -v ON_ERROR_STOP=1`. The script is a single transaction. For a separate runtime DB role, grant `USAGE` on the schema, `SELECT` on `dashboard_admin` and `dashboard_admin_station`, and `SELECT, INSERT, DELETE` on `dashboard_admin_session`. Keep account provisioning under an operator role. Existing grants for telemetry and station operations remain necessary. If an older test deployment already has the admin tables, use a separately reviewed upgrade migration for any data that must be retained.
3. Make two root-owned mode `0600` systemd environment files. In `/etc/embedded-backend/admin-auth.env`, set `JWT_SECRET`, `EMAIL_USER`, `EMAIL_FROM`, and `EMAIL_PASS`. In `/etc/embedded-backend/bridge-auth.env`, set `BRIDGE_API_KEY`, which both services read. Generate each random secret independently, for example with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"` on the server. Use the same Gmail address for `EMAIL_USER` and `EMAIL_FROM`, and set `EMAIL_PASS` to the 16-character Google App Password with spaces removed. Keep secret values off Git and out of service logs.
4. Install the app files, `public/` directory, `package.json`, and `package-lock.json` as one backend release. Install the matching bridge and systemd units as one rollout. Run `npm ci --omit=dev --ignore-scripts` in each installed app directory. Keep Node bound to loopback and serve through the repository's HTTPS Nginx proxy, which overwrites `X-Real-IP`. For a separate frontend origin, add its exact origin to the backend allowlist and use `Authorization: Bearer …` when calling the API. The bundled `/admin` uses the API's origin.
5. Restart the backend and bridge in a coordinated maintenance window. Verify `/health`, confirm a bridge message is saved and read back, and then use the prepared admin accounts to verify login and station access. For the course E5 demo, also verify the ESP32's certificate-authenticated MQTT/TLS connection on the actual hardware.

### Provision an admin and assign stations

Generate a password hash from `Backend/app` in a private terminal using Bash. The command reads the password without echoing it or passing it as a process argument. Give the initial password to the admin through a secure channel.

```bash
read -rsp 'New admin password: ' admin_password; printf '\n'
printf '%s' "$admin_password" | node scripts/hash-password.js
unset admin_password
```

Run the block below in `psql` as the database operator. Enter the admin email and the generated hash at the prompts, and replace the example `dispenser_id` values with the approved mapping. Repeat the assignment for a second email to give two admins access to the same station. Repeating the provision command for an existing account keeps its original password hash.

```sql
\prompt 'Administrator email: ' admin_email
\prompt 'Generated password hash: ' admin_hash
BEGIN;
INSERT INTO dashboard_admin (email, password_hash)
VALUES (lower(btrim(:'admin_email')), :'admin_hash')
ON CONFLICT (email) DO NOTHING;

INSERT INTO dashboard_admin_station (admin_id, dispenser_id)
SELECT admin_id, station.dispenser_id
FROM dashboard_admin
CROSS JOIN (VALUES (1), (2)) AS station(dispenser_id)
WHERE email = lower(btrim(:'admin_email'))
ON CONFLICT DO NOTHING;
COMMIT;
\unset admin_email
\unset admin_hash
```

For a station revocation, delete its pair from `dashboard_admin_station`. For a password reset, generate a new hash, update `password_hash`, and delete that account's sessions in the same transaction. For account revocation, disable the account and delete its sessions in one transaction.

```sql
BEGIN;
UPDATE dashboard_admin SET enabled = false WHERE email = 'operator@example.com';
DELETE FROM dashboard_admin_session
WHERE admin_id IN (SELECT admin_id FROM dashboard_admin WHERE email = 'operator@example.com');
COMMIT;
```

## Test locally

Run `npm ci --ignore-scripts` then `npm test` in `Backend/app`. The HTTP integration test uses an in-memory PostgreSQL instance and captures sign-in notifications with a test sender. It tests password-only login, shared and isolated stations, device and telemetry filtering, the bridge credential, session expiry and revocation, and the SQL rollback. Run `node Backend/mqtt-bridge/bridge.test.mjs` from the repository root for the independent bridge test. Live Gmail, EC2/RDS, and ESP32/AWS IoT verification require their respective deployed resources.

## Roll back

- **Git**. `GatewayCloud` originally ended at `986990897e3408879e6ff9da668e5414f1061b20` (PR #39). Revert the commit titled `Add admin-only dashboard access scoped to stations` on `GatewayCloud`. This makes a new revert commit and keeps subsequent history. Review any conflict with later work before committing the revert.
- **Running services**. Restore the saved backend, bridge, and their matching units together, then reload systemd and restart both. The old API again accepts requests without these auth checks. Restrict its public exposure before restoring it. The added database tables may be retained while diagnosing or preparing a redeploy.
- **Database reset**. If the operator also wants to remove the auth schema, export `dashboard_admin`, `dashboard_admin_station`, and `dashboard_admin_session` to a protected backup first. After switching off the new release, apply `database/003-admin-auth.rollback.sql` with `psql -v ON_ERROR_STOP=1`. This removes accounts, assignments, and sessions. Existing stations, devices, and telemetry stay in their original tables. Station edits and telemetry writes made while the release was active stay in the original tables too.

## References

- [ExtraCreditBackend video](https://www.youtube.com/watch?v=_6YWxpsCSFk) for reusable mail transport, Gmail App Password setup, and event-triggered email.
- [Bun1 backend](https://github.com/2110503-CEDT68/se-project-be-68-2-bun1remake) for the password-based login and JWT flow.

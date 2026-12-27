# Loopline architecture — Dev 1 view (report and trace)

Written from the code in this repo on 28 Dec 2026. Only the incident module is built. Everything else is a placeholder.

## 1. Overview

One Node 22 process. Express serves the API and, in production, the built React app. PostgreSQL stores everything. No separate service, no queue, no AI at runtime.

```mermaid
flowchart LR
  B[Browser: React + Vite] -- "JSON over /api, cookie sid" --> E[Express app]
  E -- "requireAuth, requireRole" --> M[incidents module]
  M -- "zod parse, withTx" --> S[(PostgreSQL)]
  M -- "applyTransition: status + event" --> S
  E -- "/api/jobs/tick or every 5 min" --> J[jobs runner: 9 stubs]
  J -. "run() is empty today" .-> S
```

Built: `server/src/modules/incidents/{routes,service}.ts`, `server/src/core/**`, `web/src/features/incidents/**`, and the routes `/`, `/report`, `/incidents/:id`.
Placeholder, not working: `server/src/modules/{auth,community,attachments,resolution,staff,worker,insights,notifications}` (empty routers, so `/api/staff` returns the JSON 404), every web page except the three above, and every slot component (`StaffActions`, `AffectedButton`, `ResidentActions`, `PhotoUploader`, `SimilarIssues`, `RepeatHistory`, `NotificationBell`), which render `null`. `GET /api/auth/me` is not built. `GET /api/meta` and `POST /api/jobs/tick` exist in `app.ts`.

Auth: cookie `sid` holds a signed JWT. With `AUTH_STUB=1`, not in production, the header `X-Demo-User: <email>` also works. `req.user` gives `{id, name, role, block}`.

## 2. Data model (from `db/migrations/000_core.sql`)

| Table | What it holds | Used now |
|---|---|---|
| `users` | id, name, email, password_hash, role (resident/warden/admin), block | Yes |
| `locations` | block, floor, room | Yes (read only) |
| `messes` | mess name | Yes (read only) |
| `incidents` | category, severity, description (5–1000 chars), location, mess, meal, status, owner, due_at, review_at, created_by, version, reopen_count, flagged, idempotency_key. Unique `(created_by, idempotency_key)`; a food row needs mess and meal | Yes |
| `incident_supporters` | "I'm affected too" rows, one per user | Read only (writer is Dev 2) |
| `incident_events` | append-only log: actor, action, old_state, new_state, reason, time | Yes |
| `assignments` | worker link: token hash, expiry, revoke time | Read for `workerName`; writer is Dev 3 |
| `attachments` | photo bytes (≤ 2 MB) | No |
| `safety_alerts` | same-meal and severe alerts | No |
| `alert_incidents` | links alerts to incidents | No |
| `notifications` | one row per recipient, unique idempotency key | Written by the `done` transition. That transition has no HTTP route yet |

Status is written only by `applyTransition()` in `core/stateMachine.ts`. No other UPDATE touches `incidents.status`.

## 3. State machine (`core/stateMachine.ts`)

| Action | From | To | Who | Needs |
|---|---|---|---|---|
| `acknowledge` | open, reopened | acknowledged | warden, admin | — |
| `assign` | open, acknowledged, reopened, assigned, in_progress, waiting | assigned | warden, admin | `meta.dueAt`, `meta.workerName`; also sets `owner_id` |
| `start` | assigned, waiting | in_progress | worker, warden | — |
| `need_part` | assigned, in_progress | waiting | worker, warden | `reason`, `meta.reviewAt` |
| `done` | assigned, in_progress, waiting | awaiting_confirmation | worker, warden | — |
| `confirm` | awaiting_confirmation | verified_closed | reporter only | — |
| `reopen` | awaiting_confirmation, closed_unverified | reopened | reporter only | `reason`; from `closed_unverified` only within 7 days; adds 1 to `reopen_count` |
| `timeout` | awaiting_confirmation | closed_unverified | system | — |
| `admin_close` | any state except the two closed ones | closed_unverified | admin | `reason`, and `version` from the route |

Order of checks: row lock, version (409 `VERSION_CONFLICT`), from-state (409 `BAD_STATE`), role and reporter (403), required fields (422). `admin_close` is the only one with a route in the built module. The other actions have rules and tests but no HTTP route yet, because those endpoints belong to Dev 2 and Dev 3.

## 4. How the guarantees work

**Idempotency.** The report form makes one key per content and keeps it while the text is unchanged. The client sends it in `Idempotency-Key`; the route rejects a missing key or one over 200 characters with 400. The insert and the `created` event share one transaction. A duplicate `(created_by, idempotency_key)` hits the unique index; the route then returns the stored incident with 200 instead of 201. A repeat from another user is a different row.

**Row locking.** Every transition starts with `select … for update` on the incident row, so two requests for the same ticket wait for each other. Two admin closes with the same version: one wins, the other sees the new version and gets 409. Tests confirm exactly one `admin_close` event.

**Version checks.** `incidents.version` goes up by one on each transition. The client sends the version it saw. A mismatch means someone changed the ticket first, so the request gets 409 and the user must refresh. A stale write can never overwrite a newer one.

**Append-only log.** Each transition writes one `incident_events` row with actor, role, action, old state, new state and reason in the same transaction. A database trigger raises an error on UPDATE and DELETE of that table. The trigger does not block TRUNCATE, and a database owner can disable or drop it. A resident's actor label is stored as "Resident", not a name.

**Visibility.** Wardens and admins see all. A resident sees full detail only for tickets they reported or support. Others get the summary with no description, no room, no names. Events give 404 to anyone without full detail.

**NUL characters.** zod refuses `\u0000` in a description or an admin reason with 422, because PostgreSQL cannot store it. Newlines and tabs are kept.

## 5. Honest limitations

1. **Bad or oversized JSON returns 500.** `express.json()` rejects the body before any route runs, and `errorHandler` in `core/errors.ts` only knows `AppError`, so the user sees `INTERNAL`. The fix is a short branch in that file (shown in card D1-07). Not fixed, because the file is hot.
2. **The shared limiter counts by IP, and there is no `trust proxy`.** `core/limit.ts` is not used yet. When other modules use it behind a proxy, every user shares one address, so one busy user can block others and the real client address is lost. The incidents route avoids this by counting by user id.
3. **Rate limits live in process memory.** The report limit (10 per user per 10 minutes) is a counter in one Node process. A restart clears it, and two instances would each allow 10. `[VERIFY]` production instance count.
4. **The web shows the admin role from the demo email.** `viewerRole()` calls `GET /api/auth/me`, which is not built. It then falls back to the local demo user and guesses from the text of the email (`admin…`, `warden…`). This works only with `VITE_AUTH_STUB=1`. The guess affects only which buttons the browser shows. The server still checks the role, and an admin action from a non-admin gets 403.
5. **No automated UI tests.** Tests cover the API with supertest. Vitest runs in the Node environment and only includes `server/test/**`, so no React page has a test. Report, detail and admin close were checked by hand in a browser, but no test repeats those checks.
6. **No pagination.** `GET /api/incidents?mine=1` returns at most 50 rows with no cursor, and the detail page reloads every 15 seconds.
7. **The list route assumes supporters exist.** "My incidents" also lists tickets the user supports; that table is empty until Dev 2 writes it.
8. **A missing `SESSION_SECRET` gives a known key.** `core/auth.ts` falls back to the string `"change-me"` when the variable is unset, so anyone who knows it can sign a session cookie. Local work only, but it fails open instead of refusing to start.

**What breaks first at 10x users:** the current code is not load tested `[VERIFY]`, so this is reasoning, not measurement. Likely first: no pagination in the list and the event timeline, the detail page reloading every 15 seconds for each open tab, and the database connection pool filling before CPU does. Also the memory-only rate limit, which each instance keeps alone. Photos in Postgres are a planned-design risk only: that module is not built. The job runner is empty stubs today, so it uses no time yet.

**Placeholders:** multi-user role rules for staff actions, the worker link, the same-meal alert, photos, notifications UI, and login are not built. Nothing above describes them as working.

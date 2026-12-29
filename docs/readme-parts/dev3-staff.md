# Staff ops and worker link (Dev 3)

Written from the repository code in `server/src/modules/{staff,worker}/`, `web/src/features/{staff,worker}/`, `server/src/core/`, `server/src/app.ts`, and `server/src/index.ts`. Unverified deployment settings are marked `[VERIFY]`.

## Warden and admin workflow

### Queue (`GET /api/staff/queue?status&category`)
- Requires authentication and role `warden` or `admin` (`401` unauthenticated, `403` resident).
- Default filter excludes `verified_closed` and `closed_unverified`. Optional `status` and `category` query parameters are validated with zod (`422 VALIDATION` on invalid values).
- Runs a single SQL query returning `IncidentDTO` fields plus:
  - `ageHours`: hours since `created_at` (clamped `>= 0`).
  - `overdue`: true when `due_at` is set, `due_at < now()`, and status is not `verified_closed`, `closed_unverified`, or `awaiting_confirmation`.
  - `relatedCount`: count of incidents with the same `block` and `category` in the last 30 days, excluding self when the incident itself is within those 30 days (`0` if `location.block` is null).
- Sort order: `severity = 'severe'` first, then `overdue` descending, then oldest `created_at` (`id` ascending as tie-breaker).
- UI (`/staff`, `StaffPage.tsx`): status/category filters, clear-filters button, refresh button, cards linking to `/incidents/:id`, badges for `High`/`Severe`, `Overdue`, and `Escalated` (`reopenCount >= 2`), and due time formatted in `Asia/Kolkata` (`IST`). Redirects to `/login` on `401` when `VITE_AUTH_STUB` is off.

### Actions (`StaffActions` on `/incidents/:id`)
Every state change goes through `applyTransition()` (`server/src/core/stateMachine.ts`), which locks the incident row `FOR UPDATE`, checks `expectedVersion` (`409 VERSION_CONFLICT`), checks allowed from-state (`409 BAD_STATE`), checks role (`403 FORBIDDEN`), and checks required fields (`422 VALIDATION`). Malformed or unknown incident IDs return `404 NOT_FOUND`. Routes emit `incident.transitioned` after the transaction commits.

| Endpoint | Roles | Allowed from → to | Requirements / side effects |
|---|---|---|---|
| `POST /api/staff/incidents/:id/acknowledge` | `warden`, `admin` | `open`, `reopened` → `acknowledged` | `{ version }` |
| `POST /api/staff/incidents/:id/assign` | `warden`, `admin` | `open`, `acknowledged`, `reopened`, `assigned`, `in_progress`, `waiting` → `assigned` | `{ version, workerName, dueAt }`; `workerName` trimmed 1–120 chars (no NUL); `dueAt` ISO datetime with offset in the future. Sets `owner_id` and `due_at`, revokes previous active worker links in the same transaction, creates a new assignment row, and returns `{ incident, workerUrl }` once. |
| `POST /api/staff/incidents/:id/status` | `warden` only (`admin` gets `403`) | `start`: `assigned`, `waiting` → `in_progress`; `need_part`: `assigned`, `in_progress` → `waiting`; `done`: `assigned`, `in_progress`, `waiting` → `awaiting_confirmation` | `need_part` requires trimmed `reason` (1–1000 chars, no NUL) and `reviewAt` (ISO datetime with offset). `done` notifies the reporter in the same transaction (`done:<incidentId>:<eventId>`). |
| `POST /api/staff/incidents/:id/revoke-link` | `warden`, `admin` | No status change | Locks incident `FOR UPDATE`, sets `revoked_at = now()` on active `assignments` rows for that incident, returns `{ ok: true, revokedCount }`. Idempotent. |

UI details (`StaffActions.tsx`):
- Assign due-time presets: `4h`, `24h`, `3 days`, `Custom`.
- The issued `workerUrl` is kept in React memory only (not saved in the DB or browser storage) with **Copy** and **Share on WhatsApp** (`https://wa.me/?text=...`) buttons. It is hidden once status is `awaiting_confirmation`, `verified_closed`, or `closed_unverified`.
- Clicking `Done` clears the in-memory link in the UI, but does **not** revoke the link in the database.
- Viewer role is loaded from `GET /api/auth/me`; only when `VITE_AUTH_STUB=1` does it fall back to guessing from the demo email prefix (`admin*` / `warden*`). The server still enforces roles.
- On `409`, the UI shows a conflict message and calls `onChanged()` to reload the incident.

## Worker link design

- **Token generation and storage:** `randomBytes(32).toString('base64url')` (at least 43 URL-safe characters). Only the SHA-256 hex digest is stored in `assignments.token_hash`; the raw token is never stored in Postgres.
- **Delivery and headers:** `workerUrl` is `${APP_URL}/w#<token>` (`APP_URL` defaults to `http://localhost:5173`, trailing slashes stripped; `[VERIFY]` production `APP_URL`). The `#` fragment is not sent by browsers in HTTP request URLs or standard server access logs. `WorkerPage` (`/w`) reads `window.location.hash` and sends the token in `X-Worker-Token` with `credentials: 'omit'`, `cache: 'no-store'`, and `referrerPolicy: 'no-referrer'`.
- **Expiry:** `expires_at = now() + (WORKER_LINK_HOURS * interval '1 hour')`. Default `WORKER_LINK_HOURS` is `24` (falls back to `24` if unset, non-finite, or `<= 0`; `[VERIFY]` production value).
- **Revocation:** Active links require `revoked_at is null and expires_at > now()`. Links are revoked by `POST /api/staff/incidents/:id/revoke-link`, by reassigning (`assign`), or by the reporter reopening (`reopen`). They are **not** automatically revoked by `done`, `confirm`, `timeout`, or `admin_close`.
- **Uniform errors:** Missing, malformed (empty, >256 chars, NUL, or whitespace), unknown, expired, and revoked tokens all return the exact same `404` `{ error: { code: 'NOT_FOUND', message: 'This link is invalid or has expired.' } }` on both GET and POST (POST checks token validity before parsing the body).
- **Read-only GET (`GET /api/worker/task`):** Never changes incident status, version, or events. Sets `assignments.first_opened_at = now()` once when null. Returns only `{ code, category, severity, description, block, floor, room, status, version, due }` — no reporter name, supporter list/count, owner name, timeline, or photos.
- **Update action (`POST /api/worker/task/action`):** Accepts `{ action: 'start'|'need_part'|'done', version, reason?, reviewAt? }`. Locks the `incidents` row `FOR UPDATE` first (matching `assign`, `reopen`, and `revoke-link` lock order), re-verifies the token is still active for that `incident_id`, and ignores any `incidentId` in the body so a token can only touch its assigned ticket. Calls `applyTransition()` with actor `{ id: null, role: 'worker', label: assignment.worker_name }` and emits `incident.transitioned` after commit.
- **Rate limit:** `server/src/modules/worker/routes.ts` applies `limiter(30, 10 * 60 * 1000)` (30 requests per 10 minutes per key from `core/limit.ts`).
- **UI (`/w`, `WorkerPage.tsx`):** Phone-first buttons for **Started**, **Need part** (preset reasons, optional/required note, date picker defaulting to tomorrow at 10:00 local time converted to UTC ISO), and **Done** (two-step confirmation). Once status reaches `awaiting_confirmation` or closed, action buttons are replaced with a status message.

## Escalation and reminder rules

Implemented in `server/src/modules/staff/jobs.ts` (`job.name = 'staff'`). `server/src/modules/worker/jobs.ts` is an empty placeholder.

Each candidate incident is processed in its own transaction with `SELECT ... FOR UPDATE SKIP LOCKED`, re-checking thresholds against Postgres `now()`. The job never updates `incidents.status` or `version`, and a failure on one incident is logged without stopping the others.

| Rule | Condition (hardcoded) | Recipients | Idempotency key | Event logged |
|---|---|---|---|---|
| Overdue owner reminder | `status in ('assigned', 'in_progress', 'waiting')` and `due_at <= now()` | `owner_id` (if not null) | `overdue:<incidentId>:<dueAtISO>` | None |
| 24h overdue admin escalation | Same statuses and `due_at <= now() - interval '24 hours'` | Every user with `role = 'admin'` (runs even if `owner_id` is null) | `escalate:<incidentId>:<dueAtISO>:<adminId>` | Inserts one `incident_events` row (`action='escalated'`, `actor_role='system'`, `actor_label='System'`, `old_state = new_state = status`, reason `'Overdue by 24 hours or more'`) only when at least one new admin notification row is inserted |
| Waiting review-due reminder | `status = 'waiting'` and `review_at <= now()` | `owner_id` (if not null) | `review-due:<incidentId>:<reviewAtISO>` | None |
| Severe unacknowledged reminder | `status = 'open'`, `severity = 'severe'`, and `created_at <= now() - interval '30 minutes'` | Every user with `role = 'warden'` | `severe-unacked:<incidentId>:<wardenId>` | None |

Note: the `escalated` event is inserted directly into `incident_events` (bypassing `applyTransition()`) because the incident status does not change. If zero admin accounts exist when the job runs, no `escalated` event is written; if a new admin account is added later, the next run notifies them and writes another `escalated` event.

**Scheduling:**
- `server/src/index.ts` runs `runJobs()` every `5 * 60 * 1000` ms (5 minutes) via `setInterval(...).unref()`.
- `server/src/app.ts` exposes `POST /api/jobs/tick`, requiring header `X-Job-Secret` matching `process.env.JOB_SECRET` (`403` otherwise; `[VERIFY]` production `JOB_SECRET`).

## Usability time

Usability time: **not measured yet**.

## Honest limits

- **Forwarded link works until expiry or revoke.** Anyone who obtains the URL (for example via WhatsApp forwarding or browser history) can read and act on that ticket until `expires_at` or revocation.
- **No proof of worker identity.** The link is a bearer token, not a login. The event timeline records the staff-entered `worker_name`, not a verified individual.
- **Worker can still read the ticket after Done until expiry or revoke.** Marking an incident `done` hides the link in the warden's UI and hides action buttons on `/w`, but does not set `revoked_at` in the database; `GET /api/worker/task` keeps returning the minimal task details until expiry or manual revoke (same after `confirm`, `timeout`, or `admin_close`).
- **Reminders and escalations need a scheduler calling `/api/jobs/tick`.** The built-in 5-minute `setInterval` only fires while the Node process stays awake. If the host sleeps or scales to zero, reminders and escalations wait until the server wakes or an external scheduler calls `POST /api/jobs/tick` with `X-Job-Secret` (`[VERIFY]` whether an external scheduler is configured in production).
- **`trust proxy` is not set.** Confirmed across `server/src/` (including `server/src/app.ts`). `server/src/core/limit.ts` uses `express-rate-limit` with its default IP key (`req.ip`) and in-memory store. Behind a reverse proxy, Express sees the proxy IP instead of individual client IPs, so all requests behind that proxy share one `30` requests / `10 min` bucket on `/api/worker/*` and unrelated workers can hit `429 RATE_LIMITED`. In-memory counters also reset on restart and are not shared across multiple server instances (`[VERIFY]` production proxy setup and instance count).
- **No rate limit on `/api/staff/*` and no queue pagination.** `staff/routes.ts` does not attach `limiter(...)`, and `GET /api/staff/queue` returns all matching rows in one response.
- **No future-date check on `reviewAt`.** `assign` requires `dueAt` to be in the future, but neither staff nor worker `need_part` schemas check that `reviewAt` is in the future.
- **Unassigned overdue tickets skip owner reminders.** If `owner_id` is null, owner overdue and review-due reminders are skipped (24h admin escalation still runs).
- **Stub-mode role guess on the client.** When `VITE_AUTH_STUB=1` and `/api/auth/me` fails, `StaffActions` guesses the role from the email prefix to decide which buttons to display (`[VERIFY]` `AUTH_STUB` / `VITE_AUTH_STUB` are off in production). The server still enforces roles.
- **Worker job stub.** `server/src/modules/worker/jobs.ts` does nothing; all escalation/reminder logic lives in `staff/jobs.ts`.
